-- Desfaz 20261124002790 (uma receita por comanda, G0-a).
-- Volta ao comportamento de antes, COM a receita em dobro que a 2790 corrige: o gatilho
-- comandas_on_close (on_comanda_closed) volta a lançar a comanda sem sessão e com o
-- desconto subtraído de novo, e dz23_close_comanda volta a lançar só com caixa aberto.
-- Saem a imutabilidade da comanda fechada, o índice único por comanda e a coluna
-- finance_entries.comanda_id (o vínculo gravado desde a 2790 se perde; os lançamentos
-- ficam). dz23_close_comanda mantém a assinatura e o ACL (CREATE OR REPLACE);
-- on_comanda_closed volta com o REVOKE do schema inicial e o roteiro de ACL do corte
-- volta a listá-la (reverter o commit da 2790).
-- Ordem: este SQL e o revert do commit da 2790 no mesmo deploy (o app não depende da
-- 2790: a tela lê cash_linked como antes).
-- A versão sai do histórico de migrações, se a tabela existir, senão o pré-voo acusaria
-- conformidade falsa. No mesmo procedimento: tirar o arquivo da migração e a versão 2790
-- da lista do docs/deploy/pre-voo-migracoes.sql (senão o pré-voo a mostra 'faltando').
BEGIN;

DROP TRIGGER IF EXISTS brizu_comanda_fechada_imutavel ON public.comandas;
DROP TRIGGER IF EXISTS brizu_comanda_fechada_sem_exclusao ON public.comandas;
DROP FUNCTION IF EXISTS private.brizu_comanda_fechada_imutavel();
DROP TRIGGER IF EXISTS brizu_receita_da_comanda_coerente ON public.finance_entries;
DROP FUNCTION IF EXISTS private.brizu_receita_da_comanda_coerente();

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

  UPDATE public.comandas
     SET status = 'closed',
         payment_method = _payment_method,
         discount_cents = v_discount,
         total_cents = v_total,
         closed_at = statement_timestamp(),
         updated_at = statement_timestamp()
   WHERE id = _comanda_id;

  IF v_total > 0 THEN
    SELECT s.id
      INTO v_session
      FROM public.cash_register_sessions AS s
     WHERE s.shop_id = _shop_id
       AND s.status = 'open'
     ORDER BY s.opened_at DESC, s.id
     LIMIT 1
     FOR UPDATE;
    IF v_session IS NOT NULL THEN
      INSERT INTO public.finance_entries
        (shop_id, cash_session_id, kind, amount_cents, description,
         payment_method, entry_date, created_by)
      VALUES
        (_shop_id, v_session, 'income', v_total,
         'Comanda ' || left(_comanda_id::text, 8) || ' (' || _payment_method || ')',
         _payment_method, current_date, v_actor);
      v_cash := true;
    END IF;
  END IF;

  RETURN QUERY
    SELECT true, v_total, v_discount, v_coupon_err, v_cash, NULL::text;
END;
$$;

COMMENT ON FUNCTION public.dz23_close_comanda(_shop_id uuid, _comanda_id uuid, _payment_method text, _discount_cents integer, _coupon_code text, _created_by uuid) IS 'Closes one comanda atomically; authenticated finance authorship is always auth.uid().';

CREATE OR REPLACE FUNCTION public.on_comanda_closed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE _cat_id uuid; _net int;
BEGIN
  IF NEW.status = 'closed' AND (OLD.status IS DISTINCT FROM 'closed') THEN
    _net := GREATEST(0, NEW.total_cents - COALESCE(NEW.discount_cents, 0));
    IF _net > 0 THEN
      SELECT id INTO _cat_id FROM public.finance_categories
        WHERE shop_id = NEW.shop_id AND kind = 'income' AND lower(name) = 'comandas' LIMIT 1;
      IF _cat_id IS NULL THEN
        INSERT INTO public.finance_categories (shop_id, name, kind, color)
          VALUES (NEW.shop_id, 'Comandas', 'income', '#0ea5e9')
          RETURNING id INTO _cat_id;
      END IF;
      INSERT INTO public.finance_entries (shop_id, category_id, kind, amount_cents, description, entry_date)
        VALUES (NEW.shop_id, _cat_id, 'income', _net,
                'Comanda ' || substr(NEW.id::text,1,8) || COALESCE(' • '||NEW.payment_method, ''),
                COALESCE(NEW.closed_at, now())::date);
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- recriada, a função ganharia os grants padrão do schema public: tira todos
REVOKE ALL ON FUNCTION public.on_comanda_closed() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS comandas_on_close ON public.comandas;
CREATE TRIGGER comandas_on_close AFTER UPDATE ON public.comandas FOR EACH ROW EXECUTE FUNCTION public.on_comanda_closed();

DROP INDEX IF EXISTS public.finance_entries_uma_receita_por_comanda;
ALTER TABLE public.finance_entries DROP COLUMN IF EXISTS comanda_id;

-- Histórico de migrações: a 2790 sai, se a tabela existir (senão o pré-voo acusa a versão
-- como aplicada quando o banco já não a tem).
DO $desfazer$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002790';
  END IF;
END
$desfazer$;

COMMIT;
