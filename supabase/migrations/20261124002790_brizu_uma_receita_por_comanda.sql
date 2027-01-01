-- Uma comanda fechada gera UMA receita no livro (G0-a da receita em dobro).
--
-- Antes, fechar uma comanda gravava até dois lançamentos em finance_entries:
--   - dz23_close_comanda: o total líquido, com forma de pagamento e sessão de caixa,
--     mas SÓ quando havia caixa aberto;
--   - o gatilho comandas_on_close (on_comanda_closed): de novo, sem sessão e sem forma
--     de pagamento, e com o desconto subtraído DUAS vezes (total_cents já é o líquido).
-- Uma venda de R$ 45 com R$ 5 de desconto virava R$ 85 no livro com caixa aberto, e
-- R$ 40 sem forma de pagamento com caixa fechado.
--
-- Agora:
--   - o gatilho comandas_on_close e a função on_comanda_closed saem;
--   - dz23_close_comanda grava SEMPRE um lançamento: o total líquido, a forma de
--     pagamento, a categoria "Comandas", a sessão de caixa aberta se houver (senão
--     sem sessão), a data do fechamento no fuso da loja e o comanda_id. Se já houver
--     receita com aquele comanda_id (estado inconsistente), o fechamento aborta inteiro
--     em vez de seguir sem lançamento;
--   - finance_entries.comanda_id (FK) com índice único parcial: uma comanda gera no
--     máximo uma receita; repetir o fechamento não duplica;
--   - comanda fechada tem os campos financeiros imutáveis (status, total, desconto,
--     forma de pagamento, data de fechamento e loja) e não pode ser apagada direto;
--     a exclusão em cascata da loja continua funcionando. Os itens de comanda fechada
--     já eram barrados pelo gatilho guard_open_comanda_item_mutation.
--   - comanda não fecha sem receita: a passagem de aberta para fechada só é aceita
--     com total zero ou com a receita daquela comanda já gravada, com o mesmo valor
--     (dz23_close_comanda grava o lançamento ANTES de fechar). Sem estado de sessão:
--     a única forma de cumprir a regra é gravar a receita, e a API não grava
--     comanda_id. Inserir comanda já fechada (só papéis privilegiados têm INSERT em
--     comandas; as sementes de teste fazem isso) não gera receita: risco residual
--     registrado;
--   - finance_entries.comanda_id só é gravado pelo fechamento: a API (authenticated)
--     não o grava, e ele tem de apontar para comanda da mesma loja.
-- O lançamento não leva appointment_id: ligar comanda e atendimento é o G0-b.
-- O caixa não muda: dz23_close_cash_session continua somando só o dinheiro da sessão.
--
-- LIMITE CONHECIDO (resolvido no G0-b): a conclusão do atendimento
-- (on_appointment_completed) continua lançando o preço do agendamento. Se o mesmo
-- serviço também for cobrado numa comanda, a receita sai duas vezes. A ligação da
-- comanda ao atendimento é o G0-b.
--
-- Mesma assinatura e mesmo retorno de dz23_close_comanda: CREATE OR REPLACE mantém o
-- ACL da função. on_comanda_closed sai do roteiro de ACL do corte no mesmo commit.
-- Rollback: docs/deploy/rollback/20261124002790-desfaz-uma-receita-por-comanda.sql.

BEGIN;

-- 1) vínculo estável do lançamento com a comanda. NO ACTION adiada para o fim da
--    transação: a exclusão em cascata da loja apaga comandas e lançamentos, e a ordem
--    entre as duas cascatas não importa. A exclusão direta de comanda fechada é
--    recusada pelo gatilho (abaixo), não pela FK
ALTER TABLE public.finance_entries
  ADD COLUMN IF NOT EXISTS comanda_id uuid
    REFERENCES public.comandas(id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED;

CREATE UNIQUE INDEX IF NOT EXISTS finance_entries_uma_receita_por_comanda
  ON public.finance_entries (comanda_id)
  WHERE kind = 'income' AND comanda_id IS NOT NULL;

COMMENT ON COLUMN public.finance_entries.comanda_id IS
  'Comanda que gerou o lançamento (só dz23_close_comanda grava). Uma receita por comanda (índice finance_entries_uma_receita_por_comanda).';

-- 2) sai o segundo escritor (desconto em dobro, sem sessão nem forma de pagamento)
DROP TRIGGER IF EXISTS comandas_on_close ON public.comandas;
DROP FUNCTION IF EXISTS public.on_comanda_closed();

-- 3) o fechamento grava sempre um lançamento
CREATE OR REPLACE FUNCTION public.dz23_close_comanda(_shop_id uuid, _comanda_id uuid, _payment_method text, _discount_cents integer DEFAULT 0, _coupon_code text DEFAULT NULL::text, _created_by uuid DEFAULT NULL::uuid) RETURNS TABLE(ok boolean, total_cents integer, discount_cents integer, coupon_error text, cash_linked boolean, reason text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  c public.comandas%ROWTYPE;
  v_subtotal integer := 0;
  v_discount integer := greatest(coalesce(_discount_cents, 0), 0);
  v_total integer := 0;
  v_coupon_err text := NULL;
  v_session uuid;
  v_cash boolean := false;
  v_redeem record;
  v_actor uuid := coalesce(auth.uid(), _created_by);
  v_fechou timestamptz;
  v_fuso text;
  v_categoria uuid;
  v_lancamento uuid;
BEGIN
  IF NOT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('supabase_admin', 'postgres')
    OR (
      auth.uid() IS NOT NULL
      AND public.is_shop_staff(_shop_id, auth.uid())
    )
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL THEN
    v_actor := auth.uid();
  END IF;

  IF _payment_method IS NULL
     OR _payment_method NOT IN ('cash', 'pix', 'credit', 'debit', 'other') THEN
    RETURN QUERY
      SELECT false, 0, 0, NULL::text, false, 'forma_de_pagamento_invalida';
    RETURN;
  END IF;

  SELECT *
    INTO c
    FROM public.comandas
   WHERE id = _comanda_id
     AND shop_id = _shop_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY
      SELECT false, 0, 0, NULL::text, false, 'comanda_nao_encontrada';
    RETURN;
  END IF;
  IF c.status <> 'open' THEN
    RETURN QUERY
      SELECT false, c.total_cents, c.discount_cents, NULL::text, false,
             'comanda_nao_esta_aberta';
    RETURN;
  END IF;

  SELECT coalesce(sum(i.total_cents), 0)
    INTO v_subtotal
    FROM public.comanda_items AS i
   WHERE i.comanda_id = _comanda_id
     AND i.shop_id = _shop_id;

  IF v_subtotal <= 0 THEN
    RETURN QUERY
      SELECT false, 0, 0, NULL::text, false, 'comanda_sem_itens';
    RETURN;
  END IF;

  IF _coupon_code IS NOT NULL AND btrim(_coupon_code) <> '' THEN
    SELECT *
      INTO v_redeem
      FROM public.dz23_redeem_coupon(
        _shop_id,
        _coupon_code,
        v_subtotal,
        _comanda_id
      );
    IF v_redeem.ok THEN
      v_discount := v_redeem.discount_cents;
    ELSE
      v_coupon_err := v_redeem.reason;
    END IF;
  END IF;

  v_discount := least(greatest(v_discount, 0), v_subtotal);
  v_total := v_subtotal - v_discount;
  v_fechou := statement_timestamp();

  IF v_total > 0 THEN
    -- a sessão de caixa aberta da loja, se houver (a mais recente). Com o caixa
    -- fechando ao mesmo tempo, o FOR UPDATE reavalia a linha depois da espera: a
    -- sessão já fechada sai do resultado e a receita fica sem sessão
    SELECT s.id
      INTO v_session
      FROM public.cash_register_sessions AS s
     WHERE s.shop_id = _shop_id
       AND s.status = 'open'
     ORDER BY s.opened_at DESC, s.id
     LIMIT 1
     FOR UPDATE;

    SELECT sh.timezone INTO v_fuso FROM public.shops AS sh WHERE sh.id = _shop_id;

    -- a categoria Comandas da loja (reativada se estava arquivada); o mesmo
    -- ON CONFLICT (shop_id, name, kind) de on_appointment_completed
    SELECT fc.id
      INTO v_categoria
      FROM public.finance_categories AS fc
     WHERE fc.shop_id = _shop_id
       AND fc.kind = 'income'
       AND lower(fc.name) = 'comandas'
     ORDER BY fc.active DESC, fc.id
     LIMIT 1;
    IF v_categoria IS NOT NULL THEN
      UPDATE public.finance_categories SET active = true
       WHERE id = v_categoria AND active IS DISTINCT FROM true;
    ELSE
      INSERT INTO public.finance_categories (shop_id, name, kind, color)
      VALUES (_shop_id, 'Comandas', 'income', '#0ea5e9')
      ON CONFLICT (shop_id, name, kind) DO UPDATE SET active = true
      RETURNING id INTO v_categoria;
    END IF;

    INSERT INTO public.finance_entries
      (shop_id, cash_session_id, category_id, kind, amount_cents, description,
       payment_method, entry_date, created_by, comanda_id)
    VALUES
      (_shop_id, v_session, v_categoria, 'income', v_total,
       'Comanda ' || left(_comanda_id::text, 8) || ' (' || _payment_method || ')',
       _payment_method,
       (v_fechou AT TIME ZONE coalesce(v_fuso, 'America/Sao_Paulo'))::date,
       v_actor, _comanda_id)
    ON CONFLICT (comanda_id) WHERE kind = 'income' AND comanda_id IS NOT NULL
    DO NOTHING
    RETURNING id INTO v_lancamento;

    -- a comanda estava aberta (FOR UPDATE acima): uma receita prévia com o mesmo
    -- comanda_id é estado inconsistente; aborta tudo em vez de fechar sem lançamento
    IF v_lancamento IS NULL THEN
      RAISE EXCEPTION 'receita_da_comanda_ja_existe' USING ERRCODE = '23505',
        DETAIL = 'já existe receita para esta comanda; o fechamento foi desfeito';
    END IF;

    v_cash := v_session IS NOT NULL;
  END IF;

  -- fecha depois de gravar a receita: o gatilho brizu_comanda_fechada_imutavel só
  -- aceita a comanda fechada com a receita dela já no livro (ou total zero)
  UPDATE public.comandas
     SET status = 'closed',
         payment_method = _payment_method,
         discount_cents = v_discount,
         total_cents = v_total,
         closed_at = v_fechou,
         updated_at = v_fechou
   WHERE id = _comanda_id;


  RETURN QUERY
    SELECT true, v_total, v_discount, v_coupon_err, v_cash, NULL::text;
END;
$$;

COMMENT ON FUNCTION public.dz23_close_comanda(_shop_id uuid, _comanda_id uuid, _payment_method text, _discount_cents integer, _coupon_code text, _created_by uuid) IS
  'Closes one comanda atomically and records exactly one income entry (with the open cash session when there is one); authenticated finance authorship is always auth.uid().';

-- 4) comanda fechada: campos financeiros imutáveis e sem exclusão direta
-- SECURITY DEFINER: a conferência da loja-mãe não depende da RLS de quem apaga
CREATE OR REPLACE FUNCTION private.brizu_comanda_fechada_imutavel() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- só a exclusão em cascata da loja passa: quando a cascata chega à comanda, a
    -- linha da loja já foi apagada no mesmo comando e não é mais visível
    IF OLD.status = 'closed'
       AND EXISTS (SELECT 1 FROM public.shops AS sh WHERE sh.id = OLD.shop_id) THEN
      RAISE EXCEPTION 'comanda_fechada_imutavel' USING ERRCODE = '55000',
        DETAIL = 'comanda fechada não pode ser apagada';
    END IF;
    RETURN OLD;
  END IF;

  -- não fecha sem receita: total zero, ou a receita da comanda já gravada com o
  -- mesmo valor (dz23_close_comanda grava antes de fechar)
  IF OLD.status <> 'closed' AND NEW.status = 'closed'
     AND coalesce(NEW.total_cents, 0) > 0
     AND NOT EXISTS (SELECT 1 FROM public.finance_entries AS f
                      WHERE f.comanda_id = NEW.id AND f.kind = 'income'
                        AND f.amount_cents = NEW.total_cents) THEN
    RAISE EXCEPTION 'comanda_fecha_so_com_receita' USING ERRCODE = '55000',
      DETAIL = 'feche a comanda por dz23_close_comanda, que grava a receita';
  END IF;

  IF OLD.status = 'closed' AND (
       NEW.status IS DISTINCT FROM OLD.status
    OR NEW.total_cents IS DISTINCT FROM OLD.total_cents
    OR NEW.discount_cents IS DISTINCT FROM OLD.discount_cents
    OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
    OR NEW.closed_at IS DISTINCT FROM OLD.closed_at
    OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
  ) THEN
    RAISE EXCEPTION 'comanda_fechada_imutavel' USING ERRCODE = '55000',
      DETAIL = 'status, total, desconto, forma de pagamento, data de fechamento e loja de comanda fechada não mudam';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.brizu_comanda_fechada_imutavel() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS brizu_comanda_fechada_imutavel ON public.comandas;
CREATE TRIGGER brizu_comanda_fechada_imutavel
  BEFORE UPDATE OF status, total_cents, discount_cents, payment_method, closed_at, shop_id
  ON public.comandas
  FOR EACH ROW EXECUTE FUNCTION private.brizu_comanda_fechada_imutavel();

DROP TRIGGER IF EXISTS brizu_comanda_fechada_sem_exclusao ON public.comandas;
CREATE TRIGGER brizu_comanda_fechada_sem_exclusao
  BEFORE DELETE ON public.comandas
  FOR EACH ROW EXECUTE FUNCTION private.brizu_comanda_fechada_imutavel();

-- 5) finance_entries.comanda_id: só o fechamento grava, e sempre da mesma loja.
--    SECURITY INVOKER de propósito: current_user é quem grava (authenticated pela API;
--    o dono da função dentro de dz23_close_comanda, que é SECURITY DEFINER)
CREATE OR REPLACE FUNCTION private.brizu_receita_da_comanda_coerente() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.comanda_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'comanda_id_so_pelo_fechamento' USING ERRCODE = '42501',
      DETAIL = 'o vínculo com a comanda é gravado só por dz23_close_comanda';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.comandas AS c
                  WHERE c.id = NEW.comanda_id AND c.shop_id = NEW.shop_id) THEN
    RAISE EXCEPTION 'comanda_de_outra_loja' USING ERRCODE = '23503',
      DETAIL = 'o lançamento e a comanda têm de ser da mesma loja';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.brizu_receita_da_comanda_coerente() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS brizu_receita_da_comanda_coerente ON public.finance_entries;
CREATE TRIGGER brizu_receita_da_comanda_coerente
  BEFORE INSERT OR UPDATE OF comanda_id, shop_id ON public.finance_entries
  FOR EACH ROW EXECUTE FUNCTION private.brizu_receita_da_comanda_coerente();

COMMIT;
