-- Um atendimento gera UMA receita, e o dia do lançamento é o da loja (receita em dobro, parte 2).
--
-- Antes:
--   - concluir o atendimento lançava o preço, e a comanda do mesmo atendimento lançava de novo:
--     nada ligava uma ao outro (limite declarado na 20261124002790);
--   - a conclusão gravava starts_at::date e o lançamento sem data usava CURRENT_DATE, os dois no
--     fuso do banco (UTC): das 21h em diante, em Brasília, a receita caía no dia seguinte e, no
--     último dia do mês, no mês seguinte.
--
-- Agora:
--   - brizu_abrir_comanda_do_atendimento abre a comanda DO atendimento, com cliente, profissional
--     e serviço pelo preço combinado; pedir de novo devolve a que já existe (uma comanda viva por
--     atendimento, por índice);
--   - quem lança: concluiu sem comanda, a conclusão. Fechou a comanda depois, ela ASSUME a mesma
--     linha (valor cobrado, forma, sessão, dia do pagamento). Fechou antes de concluir, a comanda
--     lança e a conclusão não lança. Desconto de 100%: sem receita, nas duas ordens;
--   - "cobra o atendimento" = comanda ligada a ele com ao menos um serviço. Só com produto, é outra
--     venda: as duas receitas ficam. Comanda avulsa e conclusão sem comanda: como antes. Comanda
--     cancelada não mexe no livro;
--   - índice único: uma receita por atendimento;
--   - o que a comanda muda ou tira do livro fica em brizu_historico_do_livro, que não se altera nem
--     se apaga e só a dona lê (brizu_dona_da_loja: a principal e quem é membro como dona). audit_logs não serve: qualquer
--     membro da loja lê, e ali iria valor do financeiro;
--   - o dia vem de shops.timezone (private.brizu_dia_da_loja), nunca do fuso do banco: na conclusão,
--     no fechamento, em dz23_record_cash_entry e no lançamento sem data (gatilho).
--
-- Travas: sempre atendimento, depois comanda, depois sessão de caixa. Provado com duas conexões em
-- tests/sql/receita-do-atendimento-concorrencia.sh.
--
-- PARA, sem mudar nada, se já houver dois lançamentos de receita com o mesmo atendimento ou duas
-- comandas vivas do mesmo atendimento (passo 37 do pré-voo). Não corrige o passado: o relatório é
-- docs/deploy/relatorio-receita-do-atendimento.sql, só leitura.
-- Rollback: docs/deploy/rollback/20261124003148-desfaz-uma-receita-por-atendimento.sql.

BEGIN;

SET LOCAL lock_timeout = '10s';

DO $$
DECLARE v_receitas bigint; v_comandas bigint;
BEGIN
  SELECT count(*) INTO v_receitas FROM (
    SELECT 1 FROM public.finance_entries WHERE kind = 'income' AND appointment_id IS NOT NULL
     GROUP BY appointment_id HAVING count(*) > 1) AS d;
  SELECT count(*) INTO v_comandas FROM (
    SELECT 1 FROM public.comandas WHERE status <> 'canceled' AND appointment_id IS NOT NULL
     GROUP BY appointment_id HAVING count(*) > 1) AS d;
  IF v_receitas > 0 OR v_comandas > 0 THEN
    RAISE EXCEPTION 'REPROVADO: % atendimento(s) com mais de uma receita e % com mais de uma comanda viva; nada foi mudado (passo 37 do pré-voo)',
      v_receitas, v_comandas;
  END IF;
END $$;

-- 1) o dia da loja. Sem fuso (loja inexistente) devolve NULL, e entry_date é NOT NULL: falha alto
--    em vez de cair no fuso do banco
CREATE FUNCTION private.brizu_dia_da_loja(_shop_id uuid, _quando timestamp with time zone) RETURNS date
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT (_quando AT TIME ZONE s.timezone)::date FROM public.shops AS s WHERE s.id = _shop_id
$$;
REVOKE ALL ON FUNCTION private.brizu_dia_da_loja(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

-- 2) uma comanda viva e uma receita por atendimento
CREATE UNIQUE INDEX comandas_uma_viva_por_atendimento
  ON public.comandas (appointment_id)
  WHERE appointment_id IS NOT NULL AND status <> 'canceled';
CREATE UNIQUE INDEX finance_entries_uma_receita_por_atendimento
  ON public.finance_entries (appointment_id)
  WHERE kind = 'income' AND appointment_id IS NOT NULL;

CREATE FUNCTION private.brizu_comanda_fechada_cobra(_appointment_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.comandas AS c
      JOIN public.comanda_items AS i ON i.comanda_id = c.id AND i.shop_id = c.shop_id
     WHERE c.appointment_id = _appointment_id
       AND c.status = 'closed'
       AND i.kind = 'service')
$$;
REVOKE ALL ON FUNCTION private.brizu_comanda_fechada_cobra(uuid) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.brizu_comanda_fechada_cobra(uuid) IS
  'A comanda fechada deste atendimento cobra o serviço dele (então a conclusão não lança receita).';

-- 3) o histórico do livro
-- IF NOT EXISTS: o rollback deixa a tabela quando ela já tem linhas (é o rastro do dinheiro)
CREATE TABLE IF NOT EXISTS public.brizu_historico_do_livro (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  -- sem FK: o lançamento pode ter saído do livro, e o rastro fica
  lancamento_id uuid NOT NULL,
  appointment_id uuid,
  comanda_id uuid,
  motivo text NOT NULL CHECK (motivo IN ('comanda_assumiu', 'desconto_total')),
  valor_antes_cents integer NOT NULL,
  dia_antes date NOT NULL,
  descricao_antes text,
  categoria_antes_id uuid,
  forma_antes text,
  sessao_antes_id uuid,
  valor_depois_cents integer NOT NULL CHECK (valor_depois_cents >= 0),
  -- NULL quando a receita saiu do livro
  dia_depois date,
  desconto_cents integer NOT NULL DEFAULT 0,
  cupom text,
  feito_por uuid,
  feito_em timestamp with time zone NOT NULL DEFAULT statement_timestamp()
);
CREATE INDEX IF NOT EXISTS brizu_historico_do_livro_loja_idx ON public.brizu_historico_do_livro (shop_id, feito_em DESC);
COMMENT ON TABLE public.brizu_historico_do_livro IS
  'O que o fechamento da comanda mudou ou tirou de finance_entries (valor, dia, forma e quem). Só o banco grava; não se altera nem se apaga; só a dona lê (brizu_dona_da_loja).';
COMMENT ON COLUMN public.brizu_historico_do_livro.desconto_cents IS
  'Desconto dado na comanda, sobre o total dela. Quanto o livro mudou é valor_antes_cents - valor_depois_cents: os dois diferem quando a comanda tem mais itens ou outro preço.';

ALTER TABLE public.brizu_historico_do_livro ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.brizu_historico_do_livro FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.brizu_historico_do_livro TO authenticated, service_role;
DROP POLICY IF EXISTS brizu_historico_do_livro_dona_le ON public.brizu_historico_do_livro;
CREATE POLICY brizu_historico_do_livro_dona_le ON public.brizu_historico_do_livro
  FOR SELECT TO authenticated
  USING (public.brizu_dona_da_loja(shop_id, auth.uid()));

CREATE OR REPLACE FUNCTION private.brizu_historico_do_livro_imutavel() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  -- só a exclusão em cascata da loja passa: a linha da loja já foi apagada no mesmo comando
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM public.shops AS s WHERE s.id = OLD.shop_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'historico_do_livro_imutavel' USING ERRCODE = '55000';
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_historico_do_livro_imutavel() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS brizu_historico_do_livro_imutavel ON public.brizu_historico_do_livro;
CREATE TRIGGER brizu_historico_do_livro_imutavel
  BEFORE UPDATE OR DELETE ON public.brizu_historico_do_livro
  FOR EACH ROW EXECUTE FUNCTION private.brizu_historico_do_livro_imutavel();

-- 4) lançamento sem data: o dia de hoje na loja, não CURRENT_DATE
-- O padrão vira uma expressão nula, que o gatilho abaixo preenche: sem padrão nenhum, os tipos gerados
-- passariam a exigir a data de toda tela que grava
ALTER TABLE public.finance_entries ALTER COLUMN entry_date SET DEFAULT nullif(CURRENT_DATE, CURRENT_DATE);
CREATE FUNCTION private.brizu_dia_do_lancamento() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF NEW.entry_date IS NULL THEN
    NEW.entry_date := private.brizu_dia_da_loja(NEW.shop_id, statement_timestamp());
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_dia_do_lancamento() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_dia_do_lancamento
  BEFORE INSERT ON public.finance_entries
  FOR EACH ROW EXECUTE FUNCTION private.brizu_dia_do_lancamento();

-- 5) o vínculo do lançamento com o atendimento é da conclusão e do fechamento da comanda: gravado
--    pela API (a dona insere direto em finance_entries), ocuparia o lugar da receita verdadeira.
--    SECURITY INVOKER de propósito: current_user é quem grava, como em
--    brizu_receita_da_comanda_coerente. A API não tem UPDATE na tabela.
CREATE FUNCTION private.brizu_receita_do_atendimento_so_servidor() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF NEW.appointment_id IS NOT NULL AND current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'appointment_id_so_pelo_atendimento' USING ERRCODE = '42501',
      DETAIL = 'o vínculo com o atendimento é gravado só pela conclusão e pelo fechamento da comanda';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_receita_do_atendimento_so_servidor() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_receita_do_atendimento_so_servidor
  BEFORE INSERT ON public.finance_entries
  FOR EACH ROW EXECUTE FUNCTION private.brizu_receita_do_atendimento_so_servidor();

-- 6) a comanda do atendimento: da mesma loja, e o vínculo não troca (só sai quando o atendimento é
--    apagado, pela FK ON DELETE SET NULL)
CREATE FUNCTION private.brizu_comanda_do_atendimento_coerente() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF NEW.appointment_id IS NULL THEN
    IF TG_OP = 'UPDATE' AND OLD.appointment_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.appointments AS a WHERE a.id = OLD.appointment_id) THEN
      RAISE EXCEPTION 'vinculo_da_comanda_nao_muda' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.appointment_id IS DISTINCT FROM OLD.appointment_id THEN
    RAISE EXCEPTION 'vinculo_da_comanda_nao_muda' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.appointments AS a
                  WHERE a.id = NEW.appointment_id AND a.shop_id = NEW.shop_id) THEN
    RAISE EXCEPTION 'atendimento_de_outra_loja' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_comanda_do_atendimento_coerente() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_comanda_do_atendimento_coerente
  BEFORE INSERT OR UPDATE OF appointment_id ON public.comandas
  FOR EACH ROW EXECUTE FUNCTION private.brizu_comanda_do_atendimento_coerente();

-- 7) abrir a comanda do atendimento
CREATE FUNCTION public.brizu_abrir_comanda_do_atendimento(_shop_id uuid, _appointment_id uuid)
    RETURNS TABLE(ok boolean, comanda_id uuid, situacao text, reason text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  a public.appointments%ROWTYPE;
  v_comanda uuid;
  v_situacao text;
  v_servico text;
  v_preco integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_staff(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT public.dz23_can_write(_shop_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop_is_read_only';
  END IF;

  -- a trava do atendimento serializa dois cliques e a conclusão
  SELECT ap.* INTO a
    FROM public.appointments AS ap
   WHERE ap.id = _appointment_id AND ap.shop_id = _shop_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::text, 'atendimento_nao_encontrado'::text;
    RETURN;
  END IF;

  SELECT c.id, c.status INTO v_comanda, v_situacao
    FROM public.comandas AS c
   WHERE c.appointment_id = a.id AND c.status <> 'canceled';
  IF FOUND THEN
    RETURN QUERY SELECT true, v_comanda, CASE v_situacao WHEN 'closed' THEN 'ja_fechada' ELSE 'ja_aberta' END, NULL::text;
    RETURN;
  END IF;

  IF a.status IN ('canceled', 'no_show') THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::text, 'atendimento_sem_cobranca'::text;
    RETURN;
  END IF;

  INSERT INTO public.comandas (shop_id, appointment_id, client_id, professional_id, opened_by)
  VALUES (_shop_id, a.id, a.client_id, a.professional_id, auth.uid())
  RETURNING id INTO v_comanda;

  -- o preço combinado no agendamento, não o do catálogo. Preço zero (pacote, cortesia) não vira
  -- item: não há serviço a cobrar
  v_preco := round(a.price * 100)::integer;
  IF v_preco > 0 THEN
    SELECT s.name INTO v_servico FROM public.services AS s WHERE s.id = a.service_id;
    INSERT INTO public.comanda_items
      (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
    VALUES (v_comanda, _shop_id, 'service', a.service_id, coalesce(v_servico, 'Serviço'), v_preco, 1, v_preco);
  END IF;

  RETURN QUERY SELECT true, v_comanda, 'nova'::text, NULL::text;
END;
$$;
COMMENT ON FUNCTION public.brizu_abrir_comanda_do_atendimento(uuid, uuid) IS
  'Abre (ou devolve) a comanda viva do atendimento, com cliente, profissional e serviço pelo preço combinado. Equipe de atendimento (is_shop_staff) e loja que pode escrever.';
REVOKE ALL ON FUNCTION public.brizu_abrir_comanda_do_atendimento(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_abrir_comanda_do_atendimento(uuid, uuid) TO authenticated;

-- 8) concluir: lança só se a comanda não cobrou, no dia da loja
CREATE OR REPLACE FUNCTION public.on_appointment_completed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  _points int;
  _cat_id uuid;
  _prof_pct numeric;
  _svc_pct numeric;
  _pct numeric;
  _commission numeric;
  _cashback_pct numeric;
  _cashback_cents int;
BEGIN
  IF NEW.status = 'completed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'completed') THEN
    IF NEW.client_id IS NOT NULL AND NEW.price IS NOT NULL AND NEW.price > 0 THEN
      _points := GREATEST(1, floor(NEW.price)::int);
      SELECT cashback_pct INTO _cashback_pct FROM public.shops WHERE id = NEW.shop_id;
      _cashback_cents := ROUND((NEW.price * 100) * (COALESCE(_cashback_pct, 0) / 100.0))::int;
      INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, cashback_delta_cents, reason, appointment_id)
      VALUES (NEW.shop_id, NEW.client_id, 'earn_points', _points, COALESCE(_cashback_cents, 0), 'Atendimento concluído', NEW.id);
    END IF;
    -- a receita do atendimento é uma só: se a comanda que cobra este atendimento já fechou,
    -- o dinheiro está lá (ou o desconto foi de 100%) e a conclusão não lança. O fechamento
    -- trava a linha do atendimento antes, então aqui ele já terminou ou ainda não começou
    IF NEW.price IS NOT NULL AND NEW.price > 0
       AND NOT private.brizu_comanda_fechada_cobra(NEW.id) THEN
      SELECT id INTO _cat_id FROM public.finance_categories WHERE shop_id = NEW.shop_id AND kind = 'income' AND lower(name) = 'serviços' LIMIT 1;
      IF _cat_id IS NULL THEN
        INSERT INTO public.finance_categories (shop_id, name, kind, color) VALUES (NEW.shop_id, 'Serviços', 'income', '#10b981')
          ON CONFLICT (shop_id, name, kind) DO UPDATE SET active = true RETURNING id INTO _cat_id;
      END IF;
      INSERT INTO public.finance_entries (shop_id, category_id, kind, amount_cents, description, entry_date, appointment_id)
      VALUES (NEW.shop_id, _cat_id, 'income', (NEW.price * 100)::int, 'Atendimento concluído', private.brizu_dia_da_loja(NEW.shop_id, NEW.starts_at), NEW.id);
    END IF;
    IF NEW.professional_id IS NOT NULL AND NEW.price IS NOT NULL AND NEW.price > 0 THEN
      SELECT commission_pct INTO _prof_pct FROM public.professionals WHERE id = NEW.professional_id;
      IF NEW.service_id IS NOT NULL THEN
        SELECT commission_pct INTO _svc_pct FROM public.services WHERE id = NEW.service_id;
      END IF;
      _pct := COALESCE(_svc_pct, _prof_pct);
      IF _pct IS NOT NULL AND _pct > 0 THEN
        _commission := round((NEW.price * _pct / 100.0)::numeric, 2);
        INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status)
        VALUES (NEW.shop_id, NEW.professional_id, NEW.id, _commission, 'pending') ON CONFLICT DO NOTHING;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- 9) fechar a comanda: assume a receita da conclusão, ou lança a do atendimento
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
  v_atendimento uuid;
  v_cobra_atendimento boolean := false;
  v_antes public.finance_entries%ROWTYPE;
  v_dia date;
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

  -- a ordem das travas é sempre atendimento e depois comanda (a conclusão já segura a linha
  -- do atendimento quando lança a receita): fechar e concluir ao mesmo tempo não se cruzam
  SELECT k.appointment_id INTO v_atendimento
    FROM public.comandas AS k
   WHERE k.id = _comanda_id AND k.shop_id = _shop_id;
  IF v_atendimento IS NOT NULL THEN
    PERFORM 1 FROM public.appointments AS a WHERE a.id = v_atendimento FOR UPDATE;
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
  -- o atendimento foi apagado entre a leitura e a trava: segue como comanda avulsa
  v_atendimento := c.appointment_id;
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
  v_dia := private.brizu_dia_da_loja(_shop_id, v_fechou);

  -- a comanda cobra o atendimento quando está ligada a ele e tem serviço; só com produto,
  -- a venda é outra receita e a do atendimento continua sendo a da conclusão
  v_cobra_atendimento := v_atendimento IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.comanda_items AS i
     WHERE i.comanda_id = _comanda_id AND i.shop_id = _shop_id AND i.kind = 'service');
  IF v_cobra_atendimento THEN
    SELECT f.* INTO v_antes
      FROM public.finance_entries AS f
     WHERE f.appointment_id = v_atendimento AND f.kind = 'income'
     FOR UPDATE;
  END IF;

  -- desconto de 100%: a receita da conclusão sai do livro, com o rastro de quem deu
  IF v_total = 0 AND v_antes.id IS NOT NULL THEN
    INSERT INTO public.brizu_historico_do_livro
      (shop_id, lancamento_id, appointment_id, comanda_id, motivo,
       valor_antes_cents, dia_antes, descricao_antes, categoria_antes_id, forma_antes, sessao_antes_id,
       valor_depois_cents, desconto_cents, cupom, feito_por)
    VALUES
      (_shop_id, v_antes.id, v_atendimento, _comanda_id, 'desconto_total',
       v_antes.amount_cents, v_antes.entry_date, v_antes.description, v_antes.category_id,
       v_antes.payment_method, v_antes.cash_session_id,
       0, v_discount, CASE WHEN v_coupon_err IS NULL THEN nullif(btrim(_coupon_code), '') END, v_actor);
    DELETE FROM public.finance_entries WHERE id = v_antes.id;
  END IF;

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

    IF v_antes.id IS NOT NULL THEN
      -- o atendimento já tinha sido concluído: a comanda assume a linha dele (valor cobrado,
      -- forma, sessão e o dia do pagamento) e o que havia antes fica no histórico
      INSERT INTO public.brizu_historico_do_livro
        (shop_id, lancamento_id, appointment_id, comanda_id, motivo,
         valor_antes_cents, dia_antes, descricao_antes, categoria_antes_id, forma_antes, sessao_antes_id,
         valor_depois_cents, dia_depois, desconto_cents, cupom, feito_por)
      VALUES
        (_shop_id, v_antes.id, v_atendimento, _comanda_id, 'comanda_assumiu',
         v_antes.amount_cents, v_antes.entry_date, v_antes.description, v_antes.category_id,
         v_antes.payment_method, v_antes.cash_session_id,
         v_total, v_dia, v_discount,
         CASE WHEN v_coupon_err IS NULL THEN nullif(btrim(_coupon_code), '') END, v_actor);
      -- comanda_id já preenchido seria outra comanda cobrando o mesmo atendimento: não casa e
      -- o fechamento aborta abaixo
      UPDATE public.finance_entries AS f
         SET cash_session_id = v_session,
             category_id = v_categoria,
             amount_cents = v_total,
             description = 'Comanda ' || left(_comanda_id::text, 8) || ' (' || _payment_method || ')',
             payment_method = _payment_method,
             entry_date = v_dia,
             created_by = v_actor,
             comanda_id = _comanda_id
       WHERE f.id = v_antes.id AND f.comanda_id IS NULL
      RETURNING f.id INTO v_lancamento;
    ELSE
      INSERT INTO public.finance_entries
        (shop_id, cash_session_id, category_id, kind, amount_cents, description,
         payment_method, entry_date, created_by, comanda_id, appointment_id)
      VALUES
        (_shop_id, v_session, v_categoria, 'income', v_total,
         'Comanda ' || left(_comanda_id::text, 8) || ' (' || _payment_method || ')',
         _payment_method, v_dia, v_actor, _comanda_id,
         CASE WHEN v_cobra_atendimento THEN v_atendimento END)
      ON CONFLICT (comanda_id) WHERE kind = 'income' AND comanda_id IS NOT NULL
      DO NOTHING
      RETURNING id INTO v_lancamento;
    END IF;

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

-- 10) o lançamento no caixa: o dia da loja
CREATE OR REPLACE FUNCTION public.dz23_record_cash_entry(_shop_id uuid, _session_id uuid, _kind text, _amount_cents integer, _description text DEFAULT NULL::text, _payment_method text DEFAULT 'cash'::text) RETURNS TABLE(id uuid, kind text, amount_cents integer, description text, payment_method text, entry_date date, created_at timestamp with time zone)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  caller_id uuid := auth.uid();
  session_row public.cash_register_sessions%ROWTYPE;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication_required';
  END IF;

  IF _kind NOT IN ('income', 'expense')
     OR _amount_cents IS NULL
     OR _amount_cents < 1
     OR _amount_cents > 100000000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_cash_entry';
  END IF;

  IF _payment_method NOT IN ('cash', 'pix', 'credit', 'debit', 'other') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_payment_method';
  END IF;

  IF _description IS NOT NULL AND length(_description) > 300 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'description_too_long';
  END IF;

  SELECT cash_session.*
    INTO session_row
    FROM public.cash_register_sessions AS cash_session
   WHERE cash_session.id = _session_id
   FOR UPDATE;

  IF NOT FOUND OR session_row.shop_id <> _shop_id THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'cash_session_not_authorized';
  END IF;

  IF NOT (
    public.is_shop_primary_owner(_shop_id, caller_id)
    OR public.has_role(caller_id, 'super_admin'::public.app_role)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'cash_entry_forbidden';
  END IF;

  IF NOT public.dz23_can_write(_shop_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop_is_read_only';
  END IF;

  IF session_row.status <> 'open' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'cash_session_not_open';
  END IF;

  RETURN QUERY
  INSERT INTO public.finance_entries (
    shop_id,
    cash_session_id,
    kind,
    amount_cents,
    description,
    payment_method,
    entry_date,
    created_by
  ) VALUES (
    _shop_id,
    _session_id,
    _kind,
    _amount_cents,
    NULLIF(btrim(_description), ''),
    _payment_method,
    private.brizu_dia_da_loja(_shop_id, statement_timestamp()),
    caller_id
  )
  RETURNING
    finance_entries.id,
    finance_entries.kind,
    finance_entries.amount_cents,
    finance_entries.description,
    finance_entries.payment_method,
    finance_entries.entry_date,
    finance_entries.created_at;
END;
$$;

COMMIT;
