-- Desfaz 20261124003148 (uma receita por atendimento e o dia da loja).
-- VOLTA A RECEITA EM DOBRO de quem conclui o atendimento e cobra na comanda, e o dia no fuso do banco
-- (UTC). Os lançamentos já gravados ficam como estão: o que a comanda assumiu continua com o valor
-- cobrado, e o que o desconto de 100% tirou não volta sozinho.
-- brizu_historico_do_livro só sai se estiver vazia: com linhas, ela é o rastro do dinheiro e fica, só
-- leitura e sem quem grave (a migração, reaplicada, a aproveita).
-- private.brizu_dia_da_loja é usada por migrações posteriores (003149, a ficha de saúde e a venda de pacote):
-- desfaça ANTES todas as que a chamam, senão elas param de funcionar.
-- Ordem: primeiro o app volta (as telas chamam brizu_abrir_comanda_do_atendimento), depois este SQL.
-- No mesmo procedimento: tirar o arquivo da migração e a versão 3148 da lista do pré-voo, e reverter o
-- roteiro de ACL do corte.
BEGIN;

SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_abrir_comanda_do_atendimento(uuid, uuid);
DROP TRIGGER IF EXISTS brizu_comanda_do_atendimento_coerente ON public.comandas;
DROP FUNCTION IF EXISTS private.brizu_comanda_do_atendimento_coerente();
DROP INDEX IF EXISTS public.comandas_uma_viva_por_atendimento;
DROP INDEX IF EXISTS public.finance_entries_uma_receita_por_atendimento;

DROP TRIGGER IF EXISTS brizu_dia_do_lancamento ON public.finance_entries;
DROP FUNCTION IF EXISTS private.brizu_dia_do_lancamento();
ALTER TABLE public.finance_entries ALTER COLUMN entry_date SET DEFAULT CURRENT_DATE;

DROP TRIGGER IF EXISTS brizu_receita_do_atendimento_so_servidor ON public.finance_entries;
DROP FUNCTION IF EXISTS private.brizu_receita_do_atendimento_so_servidor();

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
    IF NEW.price IS NOT NULL AND NEW.price > 0 THEN
      SELECT id INTO _cat_id FROM public.finance_categories WHERE shop_id = NEW.shop_id AND kind = 'income' AND lower(name) = 'serviços' LIMIT 1;
      IF _cat_id IS NULL THEN
        INSERT INTO public.finance_categories (shop_id, name, kind, color) VALUES (NEW.shop_id, 'Serviços', 'income', '#10b981')
          ON CONFLICT (shop_id, name, kind) DO UPDATE SET active = true RETURNING id INTO _cat_id;
      END IF;
      INSERT INTO public.finance_entries (shop_id, category_id, kind, amount_cents, description, entry_date, appointment_id)
      VALUES (NEW.shop_id, _cat_id, 'income', (NEW.price * 100)::int, 'Atendimento concluído', NEW.starts_at::date, NEW.id);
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
    CURRENT_DATE,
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

DROP FUNCTION IF EXISTS private.brizu_comanda_fechada_cobra(uuid);
DO $historico$
BEGIN
  IF to_regclass('public.brizu_historico_do_livro') IS NULL THEN
    RETURN;
  END IF;
  LOCK TABLE public.brizu_historico_do_livro IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.brizu_historico_do_livro) THEN
    RAISE NOTICE 'brizu_historico_do_livro tem linhas: a tabela fica (é o rastro do que mudou no livro)';
  ELSE
    DROP TABLE public.brizu_historico_do_livro;
    DROP FUNCTION IF EXISTS private.brizu_historico_do_livro_imutavel();
  END IF;
END
$historico$;
DROP FUNCTION IF EXISTS private.brizu_dia_da_loja(uuid, timestamp with time zone);

DO $$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE $q$DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124003148'$q$;
  END IF;
END $$;

COMMIT;
