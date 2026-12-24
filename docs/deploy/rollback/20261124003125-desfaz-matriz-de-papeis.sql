-- Rollback da 20261124003125 (matriz de papéis: o servidor fecha os itens 12, 13 e 14
-- da pré-homologação). Volte o app ANTES: a tela do caixa chama
-- brizu_previa_do_caixa, que este rollback apaga (sem ela a prévia mostra a
-- ressalva "Não foi possível conferir o esperado agora" e o fechamento continua).
-- Volta as políticas e GRANTs de antes (eventos de falta lidos por qualquer
-- membro; pacotes vendidos com INSERT, UPDATE e DELETE para toda a equipe) e o
-- dz23_close_cash_session com a conta dentro dele (o mesmo resultado). Nenhum dado
-- muda. Depois, REGERE a ACL do corte a partir do banco
-- (gerar-reconciliar-acl-funcoes.sql) ou volte o commit: o
-- reconciliar-acl-funcoes.sql deste commit cita as rotinas novas e falha sem elas.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- item 14: a conta volta para dentro do fechamento
CREATE OR REPLACE FUNCTION public.dz23_close_cash_session(_session_id uuid, _closing_amount_cents integer, _notes text DEFAULT NULL::text)
 RETURNS TABLE(ok boolean, expected_cents integer, difference_cents integer, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_session public.cash_register_sessions%ROWTYPE;
  v_user_id uuid := auth.uid();
  v_cash_entries bigint := 0;
  v_supplies bigint := 0;
  v_withdrawals bigint := 0;
  v_expected bigint := 0;
  v_difference bigint := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  IF _closing_amount_cents IS NULL OR _closing_amount_cents < 0 THEN
    RETURN QUERY SELECT false, NULL::integer, NULL::integer, 'invalid_closing_amount';
    RETURN;
  END IF;

  IF _notes IS NOT NULL AND length(_notes) > 500 THEN
    RETURN QUERY SELECT false, NULL::integer, NULL::integer, 'notes_too_long';
    RETURN;
  END IF;

  -- Serializes all attempts for this session. A concurrent caller waits, then
  -- observes status=closed and is rejected without changing the snapshot.
  SELECT session.*
    INTO v_session
    FROM public.cash_register_sessions AS session
   WHERE session.id = _session_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::integer, NULL::integer, 'session_not_found';
    RETURN;
  END IF;

  -- is_shop_staff is caller-bound and accepts exactly owner/admin/manager/
  -- reception. A professional or a member from another tenant is rejected.
  IF NOT public.is_shop_staff(v_session.shop_id, v_user_id) THEN
    RAISE EXCEPTION 'cash_session_close_forbidden' USING ERRCODE = '42501';
  END IF;

  IF v_session.status <> 'open' THEN
    RETURN QUERY
      SELECT false,
             v_session.expected_amount_cents,
             v_session.difference_cents,
             'session_already_closed';
    RETURN;
  END IF;

  -- Only physical cash changes the drawer balance. PIX, debit, credit and
  -- other methods remain in the financial ledger but never inflate cash.
  SELECT COALESCE(SUM(
           CASE entry.kind
             WHEN 'income' THEN entry.amount_cents::bigint
             WHEN 'expense' THEN -entry.amount_cents::bigint
             ELSE 0::bigint
           END
         ), 0)
    INTO v_cash_entries
    FROM public.finance_entries AS entry
   WHERE entry.cash_session_id = v_session.id
     AND entry.shop_id = v_session.shop_id
     AND entry.payment_method = 'cash';

  SELECT COALESCE(SUM(movement.amount_cents), 0)
    INTO v_supplies
    FROM public.cash_movements AS movement
   WHERE movement.session_id = v_session.id
     AND movement.shop_id = v_session.shop_id
     AND movement.kind = 'suprimento';

  SELECT COALESCE(SUM(movement.amount_cents), 0)
    INTO v_withdrawals
    FROM public.cash_movements AS movement
   WHERE movement.session_id = v_session.id
     AND movement.shop_id = v_session.shop_id
     AND movement.kind = 'sangria';

  v_expected := v_session.opening_amount_cents::bigint
                + v_cash_entries
                + v_supplies
                - v_withdrawals;
  v_difference := _closing_amount_cents::bigint - v_expected;

  IF v_expected < -2147483648 OR v_expected > 2147483647
     OR v_difference < -2147483648 OR v_difference > 2147483647 THEN
    RAISE EXCEPTION 'cash_session_snapshot_out_of_range'
      USING ERRCODE = '22003';
  END IF;

  UPDATE public.cash_register_sessions
     SET status = 'closed',
         closed_by = v_user_id,
         closed_at = now(),
         closing_amount_cents = _closing_amount_cents,
         expected_amount_cents = v_expected::integer,
         difference_cents = v_difference::integer,
         notes = NULLIF(btrim(_notes), '')
   WHERE id = v_session.id;

  RETURN QUERY
    SELECT true,
           v_expected::integer,
           v_difference::integer,
           NULL::text;
END;
$function$;

DROP FUNCTION IF EXISTS public.brizu_previa_do_caixa(uuid);
DROP FUNCTION IF EXISTS private.brizu_esperado_do_caixa(uuid);

-- item 13
DROP POLICY IF EXISTS "ClientPkg: gestao vende" ON public.client_packages;
DROP POLICY IF EXISTS "ClientPkg: gestao cancela" ON public.client_packages;
CREATE POLICY "ClientPkg: staff write" ON public.client_packages TO authenticated
  USING (public.is_shop_staff(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_staff(shop_id, auth.uid()));
REVOKE UPDATE (status) ON public.client_packages FROM authenticated;
GRANT DELETE, UPDATE ON public.client_packages TO authenticated;

-- item 12
DROP POLICY IF EXISTS "no_show: so a dona le" ON public.barber_no_show_events;
CREATE POLICY "members read no_show" ON public.barber_no_show_events
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "owners write no_show" ON public.barber_no_show_events TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));
DROP FUNCTION IF EXISTS public.brizu_dona_da_loja(uuid, uuid);

COMMIT;
