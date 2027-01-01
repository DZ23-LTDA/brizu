-- Matriz de papéis: o servidor fecha o que a tela não oferece (PLANO-BRIZU R59,
-- MÉDIOS 12, 13 e 14; decisões do orquestrador em 24/12). Prova célula a célula
-- em tests/sql/matriz-de-papeis.sql (fonte: tests/fixtures/matriz-de-papeis.json).
--
-- Item 12. Os eventos de falta (valor cobrado, PaymentIntent e erro da Stripe,
-- cliente) eram lidos por qualquer membro da loja ("members read no_show",
-- is_shop_member), e a tela /admin/protecao é só da dona (OWNER_ONLY em
-- src/lib/plataforma/rbac-matrix.ts). A leitura passa ao mesmo predicado da
-- tela: a dona principal (shops.owner_id) ou o membro com papel 'owner', sem
-- 'admin' (public.brizu_dona_da_loja). Sai também "owners write no_show" (FOR
-- ALL com is_shop_owner, que inclui o admin): sem GRANT de escrita desde a
-- 20261124001880, ela só dava leitura ao admin. Nenhuma tela de outro papel lê a tabela
-- pela sessão: agenda, Hoje e a prévia da falta leem pelo servidor (service
-- role) ou por funções SECURITY DEFINER; o profissional não lê a própria falta
-- em tela nenhuma, então nada abre para ele.
--
-- Item 13. Pacotes vendidos (client_packages) aceitavam INSERT, UPDATE e DELETE
-- de toda a equipe ("ClientPkg: staff write", is_shop_staff), recepção incluída,
-- e a tela de pacotes vendidos é da gestão. Agora:
--  - vender (INSERT) e cancelar (UPDATE só para status = 'canceled') ficam com
--    a gestão (is_shop_manager); a recepção sai;
--  - ninguém apaga (REVOKE DELETE): venda cancela-se por status, e o histórico
--    é prova;
--  - ninguém grava sessions_used nem outra coluna direto (UPDATE só da coluna
--    status): o saldo só anda por consume_package_session, que é SECURITY
--    DEFINER e confere saldo, validade e papel. Correção manual de saldo não
--    entra agora (nenhuma tela oferece).
--  A leitura ("ClientPkg: staff read") fica como está.
--
-- Item 14. A prévia "Esperado em caixa" somava no navegador finance_entries e
-- cash_movements, e finance_entries só é lido pela dona principal: para admin,
-- gerente e recepção a prévia saía sem as vendas em dinheiro. A conta sai para o
-- banco, num lugar só (private.brizu_esperado_do_caixa), usada pelo fechamento
-- (dz23_close_cash_session, mesmo resultado de antes) e pela prévia nova
-- (public.brizu_previa_do_caixa, só staff, como o fechamento). finance_entries
-- continua fechado para a equipe.
--
-- Desfazer: docs/deploy/rollback/20261124003125-desfaz-matriz-de-papeis.sql
BEGIN;
-- trocar política prende a tabela; não esperar atrás de uma transação longa
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------- item 12
CREATE OR REPLACE FUNCTION public.brizu_dona_da_loja(_shop_id uuid, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  -- a mesma trava de quem pergunta das outras is_shop_*: só a própria pessoa
  -- (ou o servidor)
  SELECT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin')
    OR (
      auth.uid() IS NOT NULL
      AND _user_id IS NOT NULL
      AND _user_id = auth.uid()
    )
  )
  AND (
    EXISTS (SELECT 1 FROM public.shops s WHERE s.id = _shop_id AND s.owner_id = _user_id)
    OR EXISTS (
      SELECT 1
        FROM public.shop_members m
       WHERE m.shop_id = _shop_id
         AND m.user_id = _user_id
         AND m.role = 'owner'
    )
  );
$$;

COMMENT ON FUNCTION public.brizu_dona_da_loja(uuid, uuid) IS
  'Dona da loja como a régua das telas (OWNER_ONLY): shops.owner_id ou membro com papel owner, sem admin. Só a própria pessoa pergunta (ou o servidor).';

REVOKE ALL ON FUNCTION public.brizu_dona_da_loja(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_dona_da_loja(uuid, uuid) TO authenticated, service_role;

DROP POLICY "members read no_show" ON public.barber_no_show_events;
-- "owners write no_show" (FOR ALL, is_shop_owner = owner OU admin) também lia: sem
-- GRANT de escrita para authenticated (tirado na 20261124001880), ela só servia
-- para o admin ler. As faltas são gravadas pelo servidor e por funções SECURITY
-- DEFINER; nada pela sessão escreve aqui.
DROP POLICY "owners write no_show" ON public.barber_no_show_events;
CREATE POLICY "no_show: so a dona le" ON public.barber_no_show_events
  FOR SELECT TO authenticated
  USING (public.brizu_dona_da_loja(shop_id, auth.uid()));

-- ---------------------------------------------------------------- item 13
DROP POLICY "ClientPkg: staff write" ON public.client_packages;
CREATE POLICY "ClientPkg: gestao vende" ON public.client_packages
  FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()));
CREATE POLICY "ClientPkg: gestao cancela" ON public.client_packages
  FOR UPDATE TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()) AND status = 'canceled');

REVOKE DELETE, UPDATE ON public.client_packages FROM authenticated, anon;
GRANT UPDATE (status) ON public.client_packages TO authenticated;

-- ---------------------------------------------------------------- item 14
CREATE OR REPLACE FUNCTION private.brizu_esperado_do_caixa(_session_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  -- só o dinheiro físico mexe na gaveta: abertura + vendas e despesas em
  -- dinheiro da sessão + suprimentos - sangrias. Pix, débito e crédito ficam no
  -- financeiro e nunca entram aqui. Sem a sessão, NULL.
  SELECT s.opening_amount_cents::bigint
         + coalesce((SELECT sum(CASE e.kind
                                  WHEN 'income' THEN e.amount_cents::bigint
                                  WHEN 'expense' THEN -e.amount_cents::bigint
                                  ELSE 0::bigint
                                END)
                       FROM public.finance_entries AS e
                      WHERE e.cash_session_id = s.id
                        AND e.shop_id = s.shop_id
                        AND e.payment_method = 'cash'), 0)
         + coalesce((SELECT sum(m.amount_cents)
                       FROM public.cash_movements AS m
                      WHERE m.session_id = s.id
                        AND m.shop_id = s.shop_id
                        AND m.kind = 'suprimento'), 0)
         - coalesce((SELECT sum(m.amount_cents)
                       FROM public.cash_movements AS m
                      WHERE m.session_id = s.id
                        AND m.shop_id = s.shop_id
                        AND m.kind = 'sangria'), 0)
    FROM public.cash_register_sessions AS s
   WHERE s.id = _session_id;
$$;

COMMENT ON FUNCTION private.brizu_esperado_do_caixa(uuid) IS
  'Esperado em caixa de uma sessão (só dinheiro físico). Conta única do fechamento (dz23_close_cash_session) e da prévia (brizu_previa_do_caixa). Sem checagem de papel: só é chamada por essas duas.';

REVOKE ALL ON FUNCTION private.brizu_esperado_do_caixa(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.dz23_close_cash_session(_session_id uuid, _closing_amount_cents integer, _notes text DEFAULT NULL::text)
 RETURNS TABLE(ok boolean, expected_cents integer, difference_cents integer, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_session public.cash_register_sessions%ROWTYPE;
  v_user_id uuid := auth.uid();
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

  -- a conta é a mesma da prévia (private.brizu_esperado_do_caixa), lida com a
  -- sessão já travada
  v_expected := private.brizu_esperado_do_caixa(v_session.id);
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

CREATE OR REPLACE FUNCTION public.brizu_previa_do_caixa(_session_id uuid)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_shop uuid;
  v_expected bigint;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  SELECT s.shop_id INTO v_shop FROM public.cash_register_sessions AS s WHERE s.id = _session_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- quem vê a prévia é quem fecha o caixa (a mesma trava do fechamento)
  IF NOT public.is_shop_staff(v_shop, v_user_id) THEN
    RAISE EXCEPTION 'cash_session_preview_forbidden' USING ERRCODE = '42501';
  END IF;

  v_expected := private.brizu_esperado_do_caixa(_session_id);
  IF v_expected < -2147483648 OR v_expected > 2147483647 THEN
    RAISE EXCEPTION 'cash_session_snapshot_out_of_range' USING ERRCODE = '22003';
  END IF;
  RETURN v_expected::integer;
END $$;

COMMENT ON FUNCTION public.brizu_previa_do_caixa(uuid) IS
  'Prévia do Esperado em caixa para quem fecha o caixa (is_shop_staff): a mesma conta de dz23_close_cash_session (private.brizu_esperado_do_caixa). NULL sem a sessão.';

REVOKE ALL ON FUNCTION public.brizu_previa_do_caixa(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_previa_do_caixa(uuid) TO authenticated, service_role;

COMMIT;
