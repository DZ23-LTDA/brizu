-- Estabelecimento suspenso ou bloqueado pela plataforma não fecha comanda; plano só vencido fecha (20261124003458).
--   cada situação com cada papel: dona, sócia, administração, gerência, recepção, profissional, cliente, estranho e ex-membro;
--   quem não tem papel recebe a mesma recusa em qualquer situação e não fica sabendo da suspensão;
--   recusar não mexe em comanda, item, livro, histórico, caixa nem cupom;
--   com pagamento online: acabou a suspensão, a mesma comanda fecha uma vez, mesmo com devolução no meio;
--   o caixa fecha suspenso e bloqueado.
-- Suspender durante o fechamento está em tests/sql/receita-do-atendimento-concorrencia.sh.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  -- a função libera a sessão administrativa: sem trocar a sessão, a recusa por papel não seria provada
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticator';
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT, INSERT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
CREATE FUNCTION pg_temp.igual(_veio text, _esperado text, _msg text) RETURNS void LANGUAGE sql AS $f$
  SELECT pg_temp.confere(_veio IS NOT DISTINCT FROM _esperado, _msg || ': esperado ' || _esperado || ', veio ' || coalesce(_veio, 'nulo'))
$f$;
CREATE FUNCTION pg_temp.paga(_nome text, _valor integer, _status text DEFAULT 'PAID', _devolvido integer DEFAULT 0, _prov text DEFAULT 'STRIPE')
RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO public.customer_payments
    (shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, refunded_cents, method, status, provider, provider_payment_id)
  VALUES (pg_temp.id('loja'), pg_temp.id(_nome), pg_temp.id('cliente'), _valor, 0, _devolvido,
          CASE _prov WHEN 'LOCAL' THEN 'LOCAL' ELSE 'CARD' END, _status, _prov, 'pi_prova' || replace(gen_random_uuid()::text, '-', ''))
  RETURNING id
$f$;

DO $$
DECLARE v_loja uuid; r record;
BEGIN
  INSERT INTO ids SELECT n, gen_random_uuid() FROM unnest(ARRAY['dona', 'socia', 'administracao', 'gerencia', 'recepcao', 'profissional', 'conta_cliente',
    'estranho', 'ex']) AS n;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT id, 'prova-3458-' || id || '@teste.invalid', now() FROM ids;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
  VALUES (pg_temp.id('dona'), 'Prova 3458', 'prova-3458-' || replace(pg_temp.id('dona')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo', '{barbearia}')
  RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  FOR r IN SELECT * FROM (VALUES ('dona', 'owner'), ('socia', 'owner'), ('administracao', 'admin'), ('gerencia', 'manager'), ('recepcao', 'reception'),
                                 ('profissional', 'professional'), ('ex', 'owner')) AS x(quem, papel) LOOP
    INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, pg_temp.id(r.quem), r.papel::public.member_role) ON CONFLICT DO NOTHING;
  END LOOP;
  DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = pg_temp.id('ex');
  WITH c AS (INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente Prova', '61900003458', pg_temp.id('conta_cliente')) RETURNING id)
  INSERT INTO ids SELECT 'cliente', id FROM c;
  WITH p AS (INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Ana Prova') RETURNING id) INSERT INTO ids SELECT 'prof', id FROM p;
  WITH s AS (INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte Prova', 50, 30) RETURNING id) INSERT INTO ids SELECT 'serv', id FROM s;
  INSERT INTO public.coupons (shop_id, code, kind, value, active) VALUES (v_loja, 'PROVA10', 'percent', 10, true);
END $$;

CREATE FUNCTION pg_temp.situacao(_s text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.subscription_overrides WHERE shop_id = pg_temp.id('loja');
  UPDATE public.shops SET suspensa_em = CASE WHEN _s = 'suspenso' THEN now() END,
         plan = CASE WHEN _s = 'teste vencido' THEN 'free' ELSE 'pro' END,
         plan_status = (CASE WHEN _s = 'vencido' THEN 'past_due' ELSE 'active' END),
         trial_ends_at = now() - interval '60 days',
         plan_expires_at = CASE WHEN _s = 'teste vencido' THEN NULL WHEN _s = 'vencido' THEN now() - interval '10 days' ELSE now() + interval '20 days' END
   WHERE id = pg_temp.id('loja');
  IF _s LIKE 'bloque%' THEN
    INSERT INTO public.subscription_overrides (shop_id, new_plan, action, source, reason, granted_by, active, expires_at)
    VALUES (pg_temp.id('loja'), 'free', 'block', 'manual', 'prova', pg_temp.id('dona'), true, CASE WHEN _s = 'bloqueio que acabou' THEN now() - interval '1 hour' END);
  END IF;
  SET LOCAL session_replication_role = origin;
END $f$;
-- comanda de R$ 50; com atendimento, quando a prova é de pagamento online
CREATE FUNCTION pg_temp.comanda(_nome text, _com_atendimento boolean DEFAULT false) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid(); a uuid; n integer := (SELECT count(*) FROM ids);
BEGIN
  SET LOCAL session_replication_role = replica;
  IF _com_atendimento THEN
    a := gen_random_uuid();
    INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
    VALUES (a, pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('prof'), pg_temp.id('serv'), now() - interval '1 day' + n * interval '1 minute', now() - interval '1 day' + (n + 1) * interval '1 minute', 50, 'confirmed');
    INSERT INTO ids VALUES (_nome, a);
  END IF;
  INSERT INTO public.comandas (id, shop_id, client_id, appointment_id, total_cents) VALUES (v, pg_temp.id('loja'), pg_temp.id('cliente'), a, 5000);
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
  VALUES (v, pg_temp.id('loja'), 'service', 'Corte Prova', 5000, 1, 5000);
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES ('c:' || _nome, v);
END $f$;
-- ok:total:online:motivo, ou o erro
CREATE FUNCTION pg_temp.fecha(_nome text, _quem text, _forma text DEFAULT 'pix', _esperado integer DEFAULT NULL, _cupom text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record; v text;
BEGIN
  IF _quem = 'servidor' THEN
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    SET LOCAL ROLE service_role;
  ELSE
    PERFORM pg_temp.como(pg_temp.id(_quem));
  END IF;
  BEGIN
    SELECT * INTO r FROM public.dz23_close_comanda(pg_temp.id('loja'), pg_temp.id('c:' || _nome), _forma, 0, _cupom, NULL, _esperado);
    v := r.ok || ':' || r.total_cents || ':' || r.pago_online_cents || ':' || coalesce(r.reason, '-');
  EXCEPTION WHEN insufficient_privilege THEN v := SQLERRM;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  RETURN v;
END $f$;
-- tudo o que fechar uma comanda toca
CREATE FUNCTION pg_temp.retrato() RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT md5(concat_ws('|',
    (SELECT string_agg(c::text, ',' ORDER BY c.id) FROM public.comandas AS c WHERE c.shop_id = pg_temp.id('loja')),
    (SELECT string_agg(i::text, ',' ORDER BY i.id) FROM public.comanda_items AS i WHERE i.shop_id = pg_temp.id('loja')),
    (SELECT string_agg(f::text, ',' ORDER BY f.id) FROM public.finance_entries AS f WHERE f.shop_id = pg_temp.id('loja')),
    (SELECT string_agg(h::text, ',' ORDER BY h.id) FROM public.brizu_historico_do_livro AS h WHERE h.shop_id = pg_temp.id('loja')),
    (SELECT string_agg(g::text, ',' ORDER BY g.id) FROM public.finance_categories AS g WHERE g.shop_id = pg_temp.id('loja')),
    (SELECT string_agg(s::text, ',' ORDER BY s.id) FROM public.cash_register_sessions AS s WHERE s.shop_id = pg_temp.id('loja')),
    (SELECT string_agg(k::text, ',' ORDER BY k.id) FROM public.coupons AS k WHERE k.shop_id = pg_temp.id('loja'))))
$f$;
CREATE FUNCTION pg_temp.livro(_nome text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce(string_agg(f.kind || ':' || f.amount_cents || ':' || f.pago_online_cents || ':' || coalesce(f.payment_method, '-'), ',' ORDER BY f.kind, f.amount_cents), 'nada')
    FROM public.finance_entries AS f WHERE f.comanda_id = pg_temp.id('c:' || _nome) OR f.appointment_id = pg_temp.id(_nome)
$f$;
CREATE FUNCTION pg_temp.fecha_caixa(_quem text, _contado integer) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record;
BEGIN
  PERFORM pg_temp.como(pg_temp.id(_quem));
  SELECT * INTO r FROM public.dz23_close_cash_session(pg_temp.id('caixa'), _contado, NULL);
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  RETURN r.ok || ':' || coalesce(r.difference_cents::text, '-') || ':' || coalesce(r.reason, '-');
END $f$;
CREATE FUNCTION pg_temp.abre_caixa() RETURNS void LANGUAGE sql AS $f$
  DELETE FROM ids WHERE nome = 'caixa';
  WITH s AS (INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status) VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 1000, 'open') RETURNING id)
  INSERT INTO ids SELECT 'caixa', id FROM s;
$f$;

-- 1) cada situação com cada papel; quem recusa não deixa rastro
DO $$
DECLARE s text; q text; n integer := 0; v_antes text; v_devia text;
BEGIN
  PERFORM pg_temp.abre_caixa();
  FOREACH s IN ARRAY ARRAY['em dia', 'vencido', 'teste vencido', 'bloqueio que acabou', 'suspenso', 'bloqueado'] LOOP
    FOREACH q IN ARRAY ARRAY['dona', 'socia', 'administracao', 'gerencia', 'recepcao', 'servidor', 'profissional', 'conta_cliente', 'estranho', 'ex'] LOOP
      n := n + 1;
      PERFORM pg_temp.comanda('p' || n);
      PERFORM pg_temp.situacao(s);
      v_antes := pg_temp.retrato();
      v_devia := CASE WHEN q IN ('profissional', 'conta_cliente', 'estranho', 'ex') THEN 'forbidden'
                      WHEN s IN ('suspenso', 'bloqueado') THEN 'shop_is_read_only' ELSE 'true:4500:0:-' END;
      PERFORM pg_temp.igual(pg_temp.fecha('p' || n, q, 'cash', NULL, 'PROVA10'), v_devia, 'a: ' || s || ', ' || q);
      PERFORM pg_temp.igual((pg_temp.retrato() = v_antes)::text, (v_devia <> 'true:4500:0:-')::text, 'b: rastro em ' || s || ', ' || q);
    END LOOP;
  END LOOP;
  PERFORM pg_temp.igual(n::text, '60', 'c: todos os casos');
END $$;

-- 2) pago online: suspende, recusa, a suspensão acaba, fecha uma vez
DO $$
DECLARE s text; v_antes text;
BEGIN
  FOREACH s IN ARRAY ARRAY['suspenso', 'bloqueado'] LOOP
    PERFORM pg_temp.situacao('em dia');
    PERFORM pg_temp.comanda('parte ' || s, true);
    PERFORM pg_temp.paga('parte ' || s, 2000);
    PERFORM pg_temp.comanda('tudo ' || s, true);
    PERFORM pg_temp.paga('tudo ' || s, 5000);
    PERFORM pg_temp.situacao(s);
    v_antes := pg_temp.retrato();
    PERFORM pg_temp.igual(pg_temp.fecha('parte ' || s, 'recepcao', 'pix', 2000), 'shop_is_read_only', 'd: parte paga online, ' || s);
    PERFORM pg_temp.igual(pg_temp.fecha('tudo ' || s, 'dona', NULL, 5000), 'shop_is_read_only', 'e: tudo pago online, ' || s);
    PERFORM pg_temp.igual(pg_temp.retrato(), v_antes, 'f: sem rastro, ' || s);
    PERFORM pg_temp.situacao('em dia');
    PERFORM pg_temp.igual(pg_temp.fecha('parte ' || s, 'recepcao', 'pix', 2000), 'true:5000:2000:-', 'g: fecha depois, ' || s);
    PERFORM pg_temp.igual(pg_temp.livro('parte ' || s), 'income:5000:2000:pix', 'h: uma receita, ' || s);
    PERFORM pg_temp.igual(pg_temp.fecha('parte ' || s, 'recepcao', 'pix', 2000), 'false:5000:2000:comanda_nao_esta_aberta', 'i: uma vez só, ' || s);
    PERFORM pg_temp.igual(pg_temp.fecha('tudo ' || s, 'dona', NULL, 5000), 'true:5000:5000:-', 'j: pago todo online, ' || s);
    PERFORM pg_temp.igual(pg_temp.livro('tudo ' || s), 'income:5000:5000:online', 'k: uma receita, ' || s);
  END LOOP;
END $$;

-- 3) devolvido durante a suspensão: a tela que ficou aberta é avisada, e a comanda fecha com o valor novo
DO $$
DECLARE v_pag uuid;
BEGIN
  PERFORM pg_temp.comanda('devolvido', true);
  v_pag := pg_temp.paga('devolvido', 2000);
  PERFORM pg_temp.situacao('suspenso');
  PERFORM pg_temp.igual(pg_temp.fecha('devolvido', 'recepcao', 'pix', 2000), 'shop_is_read_only', 'l: suspenso');
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  PERFORM public.brizu_reservar_estorno(v_pag, 2000, 'prova-3458', pg_temp.id('dona'), true);
  RESET ROLE;
  PERFORM pg_temp.situacao('em dia');
  PERFORM pg_temp.igual(pg_temp.fecha('devolvido', 'recepcao', 'pix', 2000), 'false:0:0:pago_online_mudou', 'm: a tela relê');
  PERFORM pg_temp.igual(pg_temp.fecha('devolvido', 'recepcao', 'pix', 0), 'true:5000:0:-', 'n: fecha com o valor novo');
END $$;

-- 4) o caixa fecha suspenso e bloqueado, com comanda aberta esperando
DO $$
DECLARE s text;
BEGIN
  UPDATE public.cash_register_sessions SET status = 'closed', closed_at = now() WHERE id = pg_temp.id('caixa');
  FOREACH s IN ARRAY ARRAY['suspenso', 'bloqueado'] LOOP
    PERFORM pg_temp.situacao('em dia');
    PERFORM pg_temp.comanda('espera ' || s);
    PERFORM pg_temp.abre_caixa();
    PERFORM pg_temp.situacao(s);
    PERFORM pg_temp.igual(pg_temp.fecha_caixa('recepcao', 1000), 'true:0:-', 'o: caixa, ' || s);
    PERFORM pg_temp.igual((SELECT status FROM public.comandas WHERE id = pg_temp.id('c:espera ' || s)), 'open', 'p: a comanda continua aberta, ' || s);
    PERFORM pg_temp.situacao('em dia');
    PERFORM pg_temp.igual(pg_temp.fecha('espera ' || s, 'recepcao', 'cash'), 'true:5000:0:-', 'q: sem caixa aberto também fecha, ' || s);
  END LOOP;
END $$;

SELECT 'suspenso não fecha comanda: OK' AS resultado;
ROLLBACK;
