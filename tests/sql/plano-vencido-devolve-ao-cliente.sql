-- R64 (20261124003397): com o plano vencido, o dinheiro do cliente volta. Cinco estabelecimentos: teste vencido, plano
-- vencido, em dia, suspenso e bloqueado pela plataforma. Cada pedido roda como a API roda. Nada fica gravado.
BEGIN;
CREATE TEMP TABLE p(k text primary key, v uuid) ON COMMIT DROP; GRANT SELECT ON p TO PUBLIC;
CREATE FUNCTION pg_temp.v(_k text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT v FROM p WHERE k = _k $f$;
CREATE TEMP TABLE res(ord serial, loja text, grupo text, acao text, veio text) ON COMMIT DROP;
GRANT ALL ON res TO PUBLIC; GRANT ALL ON SEQUENCE res_ord_seq TO PUBLIC;
CREATE TEMP TABLE lojas(l text) ON COMMIT DROP; GRANT SELECT ON lojas TO PUBLIC;
INSERT INTO lojas VALUES ('teste'), ('plano'), ('ativa'), ('suspensa'), ('bloqueada');
INSERT INTO p SELECT l || '_' || k, gen_random_uuid() FROM lojas,
  unnest(array['loja','dona','recepcao','ficha','prof','serv','ag_pago','ag_falhou','comanda','receita','pago','pago_falhou','estorno','caixa','devolucao']) k;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users(id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
  SELECT v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', k || '-3397@teste.invalid', now(), now(), now()
    FROM p WHERE k ~ '_(dona|recepcao)$';
INSERT INTO public.shops(ramos, id, owner_id, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, suspensa_em, timezone, created_at)
  SELECT ARRAY['barbearia'], pg_temp.v(l || '_loja'), pg_temp.v(l || '_dona'), 'Prova ' || l, 'prova-3397-' || l,
         CASE l WHEN 'teste' THEN 'free' ELSE 'pro' END, CASE l WHEN 'plano' THEN 'past_due' ELSE 'active' END,
         now() - interval '10 days',
         CASE l WHEN 'teste' THEN NULL WHEN 'plano' THEN now() - interval '10 days' ELSE now() + interval '20 days' END,
         CASE l WHEN 'suspensa' THEN now() END, 'America/Sao_Paulo', now() - interval '60 days'
    FROM lojas;
INSERT INTO public.subscription_overrides(shop_id, new_plan, action, source, reason, granted_by, active)
  VALUES (pg_temp.v('bloqueada_loja'), 'free', 'block', 'manual', 'prova', pg_temp.v('bloqueada_dona'), true);
INSERT INTO public.shop_members(shop_id, user_id, role)
  SELECT pg_temp.v(l || '_loja'), pg_temp.v(l || '_' || r.k), r.papel::public.member_role
    FROM lojas, (VALUES ('dona', 'owner'), ('recepcao', 'reception')) r(k, papel);
INSERT INTO public.professionals(id, shop_id, name, active) SELECT pg_temp.v(l || '_prof'), pg_temp.v(l || '_loja'), 'Zeca', true FROM lojas;
INSERT INTO public.services(id, shop_id, name, price, duration_minutes, active)
  SELECT pg_temp.v(l || '_serv'), pg_temp.v(l || '_loja'), 'Corte', 50, 30, true FROM lojas;
INSERT INTO public.clients(id, shop_id, name, phone) SELECT pg_temp.v(l || '_ficha'), pg_temp.v(l || '_loja'), 'Cliente', '5561990000001' FROM lojas;
INSERT INTO public.appointments(id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT pg_temp.v(l || '_' || a.k), pg_temp.v(l || '_loja'), pg_temp.v(l || '_prof'), pg_temp.v(l || '_serv'), pg_temp.v(l || '_ficha'),
         a.i, a.i + interval '30 min', a.s::public.appointment_status, 50
    FROM lojas, (VALUES ('ag_pago', now() + interval '3 days', 'confirmed'), ('ag_falhou', now() + interval '4 days', 'canceled')) a(k, i, s);
INSERT INTO public.customer_payments(id, shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, method, status, provider, provider_payment_id)
  SELECT pg_temp.v(l || '_' || x.k), pg_temp.v(l || '_loja'), pg_temp.v(l || '_' || x.ag), pg_temp.v(l || '_ficha'), 2000, 2000, 'CARD', 'PAID',
         'STRIPE', 'pi_prova3397' || replace(pg_temp.v(l || '_' || x.k)::text, '-', '')
    FROM lojas, (VALUES ('pago', 'ag_pago'), ('pago_falhou', 'ag_falhou')) x(k, ag);
INSERT INTO public.customer_payment_refunds(id, shop_id, payment_id, amount_cents, idempotency_key, status)
  SELECT pg_temp.v(l || '_estorno'), pg_temp.v(l || '_loja'), pg_temp.v(l || '_pago_falhou'), 2000, 'prova-3397-' || l, 'FAILED' FROM lojas;
INSERT INTO public.comandas(id, shop_id, client_id, status, closed_at) SELECT pg_temp.v(l || '_comanda'), pg_temp.v(l || '_loja'), pg_temp.v(l || '_ficha'), 'closed', now() FROM lojas;
INSERT INTO public.finance_entries(id, shop_id, kind, amount_cents, payment_method, description, entry_date, comanda_id)
  SELECT pg_temp.v(l || '_receita'), pg_temp.v(l || '_loja'), 'income', 5000, 'cash', 'Comanda', current_date, pg_temp.v(l || '_comanda') FROM lojas;
SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.tenta(_loja text, _grupo text, _quem text, _acao text, _sql text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  _sql := regexp_replace(_sql, '\{(\w+)\}', '(SELECT v FROM p WHERE k=''' || _loja || '_\1'')', 'g');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.v(_loja || '_' || _quem), 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql INTO v;
    RAISE EXCEPTION USING ERRCODE = 'ZZ999', MESSAGE = coalesce(v, 'nulo');
  EXCEPTION WHEN SQLSTATE 'ZZ999' THEN v := SQLERRM; WHEN OTHERS THEN v := 'recusou ' || SQLSTATE || ' ' || left(SQLERRM, 120);
  END;
  RESET ROLE;
  INSERT INTO res(loja, grupo, acao, veio) VALUES (_loja, _grupo, _acao, v);
END $f$;

SET SESSION AUTHORIZATION authenticator;
DO $$ DECLARE l text; BEGIN FOR l IN SELECT x.l FROM lojas x LOOP
  PERFORM pg_temp.tenta(l, 'encerra', 'recepcao', 'abrir o caixa', 'SELECT r->>''ok'' FROM public.brizu_abrir_caixa({loja}, 1000) r');
END LOOP; END $$;
RESET SESSION AUTHORIZATION;

INSERT INTO public.cash_register_sessions(id, shop_id, opened_by, opening_amount_cents, status)
  SELECT pg_temp.v(l || '_caixa'), pg_temp.v(l || '_loja'), pg_temp.v(l || '_dona'), 10000, 'open' FROM lojas;
DO $$ DECLARE l text; v jsonb; BEGIN FOR l IN SELECT x.l FROM lojas x LOOP
  v := private.brizu_devolver_da_receita(pg_temp.v(l || '_receita'), 700, 'cash', 'montagem', pg_temp.v(l || '_devolucao'), true);
  IF (v ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: montagem em %: %', l, v; END IF;
END LOOP; END $$;

SET SESSION AUTHORIZATION authenticator;
DO $$ DECLARE l text; BEGIN FOR l IN SELECT x.l FROM lojas x LOOP
  PERFORM pg_temp.tenta(l, 'encerra', 'recepcao', 'sangria', 'SELECT r->>''ok'' FROM public.brizu_movimentar_caixa({caixa}, ''sangria'', 300) r');
  PERFORM pg_temp.tenta(l, 'encerra', 'recepcao', 'suprimento', 'SELECT r->>''ok'' FROM public.brizu_movimentar_caixa({caixa}, ''suprimento'', 300) r');
  PERFORM pg_temp.tenta(l, 'encerra', 'dona', 'devolver em dinheiro', 'SELECT r->>''ok'' FROM public.brizu_devolver_no_balcao({comanda}, 1000, ''cash'', ''não gostou'', gen_random_uuid(), true) r');
  PERFORM pg_temp.tenta(l, 'encerra', 'dona', 'devolver em Pix', 'SELECT r->>''ok'' FROM public.brizu_devolver_no_balcao({comanda}, 1000, ''pix'', ''não gostou'', gen_random_uuid(), true) r');
  PERFORM pg_temp.tenta(l, 'encerra', 'dona', 'desfazer a devolução', 'SELECT r->>''ok'' FROM public.brizu_desfazer_devolucao({devolucao}) r');
  PERFORM pg_temp.tenta(l, 'encerra', 'dona', 'ficar com o valor', 'SELECT public.brizu_ficar_com_o_valor({estorno})::text');
  PERFORM pg_temp.tenta(l, 'sempre', 'dona', 'cancelar e devolver', 'SELECT r->>''ok'' FROM public.brizu_cancelar_e_devolver({ag_pago}, {pago}, 2000) r');
  PERFORM pg_temp.tenta(l, 'nunca', 'recepcao', 'recepção devolve', 'SELECT r->>''ok'' FROM public.brizu_devolver_no_balcao({comanda}, 1000, ''pix'', ''não gostou'', gen_random_uuid(), true) r');
  PERFORM pg_temp.tenta(l, 'nunca', 'recepcao', 'recepção fica com o valor', 'SELECT public.brizu_ficar_com_o_valor({estorno})::text');
  PERFORM pg_temp.tenta(l, 'novo', 'dona', 'abrir comanda avulsa', 'SELECT (id IS NOT NULL)::text FROM public.dz23_open_comanda({loja}, {ficha})');
END LOOP; END $$;
RESET SESSION AUTHORIZATION;

DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(format('%s em %s: %s', acao, loja, veio), E'\n' ORDER BY ord) INTO v FROM res
   WHERE (veio = 'true') IS DISTINCT FROM CASE grupo WHEN 'encerra' THEN loja IN ('teste', 'plano', 'ativa') WHEN 'novo' THEN loja = 'ativa'
                                                     WHEN 'sempre' THEN true ELSE false END
      OR (grupo = 'encerra' AND loja IN ('suspensa', 'bloqueada') AND veio <> 'recusou 42501 shop_is_read_only');
  IF v IS NOT NULL THEN RAISE EXCEPTION E'FALHOU:\n%', v; END IF;
  IF (SELECT count(*) FROM res) <> 55 THEN RAISE EXCEPTION 'FALHOU: faltou caso, vieram %', (SELECT count(*) FROM res); END IF;
END $$;
SELECT 'plano vencido devolve ao cliente: OK' AS resultado;
ROLLBACK;
