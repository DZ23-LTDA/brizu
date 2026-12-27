-- public.brizu_meus_pacotes() (migração 20261124002720): os pacotes do PRÓPRIO
-- cliente para /app/pacotes, pela API de verdade (sessão authenticator com o
-- papel e o JWT de cada pessoa; por isso roda como supabase_admin, ver
-- scripts/test-db-local.mjs).
--   * o cliente vê os pacotes das SUAS fichas, nas duas lojas (ficha ligada por
--     auth_user_id e ficha ligada por user_id), em ordem de compra decrescente;
--   * o pacote de outro cliente da mesma loja não aparece; a equipe e a dona
--     sem ficha não veem nada;
--   * dado incoerente não vaza: compra com shop_id diferente do da ficha não
--     aparece; compra coerente com pacote de outra loja aparece como "Pacote",
--     sem o nome nem os serviços da outra loja; serviço de outra loja no pacote
--     não aparece. Pacote,
--     serviços e loja são todos amarrados a cp.shop_id, que tem de ser a loja da
--     ficha; não há outra divergência possível (package_id e shop_id têm FK). A
--     prova de que essas linhas seriam vistas sem os filtros está nas quebras
--     (tirar cada filtro derruba este teste);
--   * só os campos da tela: nada de preço, client_id ou package_id;
--   * anon não executa; JWT sem sub: 42501.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.anonimo() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  EXECUTE 'SET LOCAL ROLE anon';
END $f$;
CREATE FUNCTION pg_temp.sem_sub() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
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
CREATE TEMP TABLE lidos (quem text, pos int, id uuid, status text, total int, usadas int,
  pacote text, descricao text, servicos text[], loja text, loja_slug text, loja_fuso text) ON COMMIT DROP;
GRANT SELECT, INSERT ON lidos TO PUBLIC;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.anonimo(), pg_temp.sem_sub(),
  pg_temp.confere(boolean, text), pg_temp.id(text) TO PUBLIC;

-- montagem
DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_dona_b uuid := gen_random_uuid();
  v_cli uuid := gen_random_uuid(); v_outro uuid := gen_random_uuid(); v_recep uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid;
  v_ficha_a uuid; v_ficha_b uuid; v_ficha_outro uuid;
  v_srv_a uuid; v_srv_a2 uuid; v_srv_b uuid;
  v_pac_a uuid; v_pac_b uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-pac-dona-' || v_dona || '@teste.invalid'),
    (v_dona_b, 'prova-pac-donab-' || v_dona_b || '@teste.invalid'),
    (v_cli, 'prova-pac-cli-' || v_cli || '@teste.invalid'),
    (v_outro, 'prova-pac-outro-' || v_outro || '@teste.invalid'),
    (v_recep, 'prova-pac-recep-' || v_recep || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Pac A', 'prova-pac-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova Pac B', 'prova-pac-b-' || replace(v_dona_b::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_recep, 'reception'), (v_loja_b, v_dona_b, 'owner')
  ON CONFLICT DO NOTHING;

  -- o cliente tem ficha nas duas lojas: na A pelo auth_user_id, na B pelo user_id
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente', '+5511911112222', v_cli)
    RETURNING id INTO v_ficha_a;
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja_b, 'Cliente', '+5511911112222', v_cli)
    RETURNING id INTO v_ficha_b;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Outro', '+5511933334444', v_outro)
    RETURNING id INTO v_ficha_outro;

  INSERT INTO public.services (shop_id, name) VALUES (v_loja, 'Corte') RETURNING id INTO v_srv_a;
  INSERT INTO public.services (shop_id, name) VALUES (v_loja, 'Barba') RETURNING id INTO v_srv_a2;
  INSERT INTO public.services (shop_id, name) VALUES (v_loja_b, 'Serviço de B') RETURNING id INTO v_srv_b;
  -- o pacote da A lista também um serviço da B (dado incoerente): o nome não pode vazar
  INSERT INTO public.service_packages (shop_id, name, description, price_cents, service_ids, total_sessions)
  VALUES (v_loja, 'Pacote 4 cortes', 'Quatro cortes no mês', 12000, ARRAY[v_srv_a, v_srv_a2, v_srv_b], 4)
  RETURNING id INTO v_pac_a;
  INSERT INTO public.service_packages (shop_id, name, price_cents, service_ids, total_sessions)
  VALUES (v_loja_b, 'Pacote B', 9900, ARRAY[v_srv_b], 2)
  RETURNING id INTO v_pac_b;

  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used, purchased_at, expires_at, status, price_paid_cents) VALUES
    -- do cliente: na A (ativo, o mais recente) e na B (vencido)
    (v_loja, v_ficha_a, v_pac_a, 4, 1, now() - interval '1 day', now() + interval '29 days', 'active', 12000),
    (v_loja_b, v_ficha_b, v_pac_b, 2, 2, now() - interval '40 days', now() - interval '10 days', 'expired', 9900),
    -- de outro cliente da mesma loja
    (v_loja, v_ficha_outro, v_pac_a, 4, 0, now() - interval '2 days', NULL, 'active', 12000),
    -- incoerentes: compra na A com o pacote da B (aparece sem nome da B);
    -- shop_id da B com a ficha da A (não aparece)
    (v_loja, v_ficha_a, v_pac_b, 2, 0, now() - interval '3 days', NULL, 'active', 1),
    (v_loja_b, v_ficha_a, v_pac_b, 2, 0, now() - interval '4 days', NULL, 'active', 2);

  INSERT INTO ids VALUES ('dona', v_dona), ('dona_b', v_dona_b), ('cli', v_cli), ('outro', v_outro),
    ('recep', v_recep), ('loja', v_loja), ('loja_b', v_loja_b);
  SET LOCAL session_replication_role = origin;
END $$;

-- EXECUTE: anon não; authenticated sim. Retorno sem preço nem chaves internas.
DO $$
DECLARE v_res text := pg_get_function_result('public.brizu_meus_pacotes()'::regprocedure);
BEGIN
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.brizu_meus_pacotes()', 'EXECUTE'),
    'anon executa brizu_meus_pacotes');
  PERFORM pg_temp.confere(NOT has_function_privilege('public', 'public.brizu_meus_pacotes()', 'EXECUTE'),
    'PUBLIC executa brizu_meus_pacotes');
  PERFORM pg_temp.confere(has_function_privilege('authenticated', 'public.brizu_meus_pacotes()', 'EXECUTE'),
    'authenticated sem EXECUTE em brizu_meus_pacotes');
  PERFORM pg_temp.confere(v_res !~* '(price|preco|client_id|package_id|phone|telefone)',
    'o retorno expõe campo interno: ' || v_res);
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE q record;
BEGIN
  FOR q IN SELECT * FROM (VALUES ('cli'), ('outro'), ('recep'), ('dona'), ('dona_b')) AS t(quem) LOOP
    PERFORM pg_temp.como(pg_temp.id(q.quem));
    INSERT INTO lidos
      SELECT q.quem, row_number() OVER (), p.id, p.status, p.total_sessoes, p.sessoes_usadas,
             p.pacote, p.descricao, p.servicos, p.loja, p.loja_slug, p.loja_fuso
        FROM public.brizu_meus_pacotes() p;
    RESET ROLE;
  END LOOP;
END $$;
RESET SESSION AUTHORIZATION;

DO $$
DECLARE v_n int; r record;
BEGIN
  -- o cliente: as TRÊS compras dele na loja de cada ficha, da mais recente
  SELECT count(*) INTO v_n FROM lidos WHERE quem = 'cli';
  PERFORM pg_temp.confere(v_n = 3, 'o cliente deveria ver 3 pacotes, viu ' || v_n);
  SELECT * INTO r FROM lidos WHERE quem = 'cli' AND pos = 1;
  PERFORM pg_temp.confere(
    r.status = 'active' AND r.total = 4 AND r.usadas = 1 AND r.pacote = 'Pacote 4 cortes'
    AND r.descricao = 'Quatro cortes no mês' AND r.loja = 'Prova Pac A'
    AND r.loja_slug LIKE 'prova-pac-a-%' AND r.loja_fuso = 'America/Sao_Paulo' AND r.servicos = ARRAY['Barba', 'Corte'],
    '1º pacote do cliente errado (o serviço da loja B não pode aparecer): ' || row_to_json(r)::text);
  -- compra na A com o pacote da B: aparece, mas sem o nome nem os serviços da B
  SELECT * INTO r FROM lidos WHERE quem = 'cli' AND pos = 2;
  PERFORM pg_temp.confere(
    r.pacote = 'Pacote' AND r.descricao IS NULL AND r.servicos = '{}'::text[]
    AND r.loja = 'Prova Pac A' AND r.total = 2,
    'compra com pacote de outra loja: o nome ou serviço da outra loja vazou, ou a compra sumiu: ' || row_to_json(r)::text);
  SELECT * INTO r FROM lidos WHERE quem = 'cli' AND pos = 3;
  PERFORM pg_temp.confere(
    r.status = 'expired' AND r.usadas = 2 AND r.pacote = 'Pacote B' AND r.loja = 'Prova Pac B'
    AND r.servicos = ARRAY['Serviço de B'],
    '3º pacote do cliente (ficha pelo user_id, na loja B) errado: ' || row_to_json(r)::text);
  -- o outro cliente: só o dele
  SELECT count(*) INTO v_n FROM lidos WHERE quem = 'outro';
  PERFORM pg_temp.confere(v_n = 1, 'o outro cliente deveria ver 1 pacote, viu ' || v_n);
  PERFORM pg_temp.confere(
    NOT EXISTS (SELECT 1 FROM lidos a JOIN lidos b ON a.id = b.id WHERE a.quem = 'cli' AND b.quem = 'outro'),
    'um pacote apareceu para os dois clientes');
  -- equipe e donas, sem ficha: nada
  SELECT count(*) INTO v_n FROM lidos WHERE quem IN ('recep', 'dona', 'dona_b');
  PERFORM pg_temp.confere(v_n = 0, 'equipe ou dona sem ficha viu ' || v_n || ' pacote(s)');
END $$;

-- anon: sem EXECUTE; JWT sem sub: 42501
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
BEGIN
  PERFORM pg_temp.anonimo();
  BEGIN
    PERFORM * FROM public.brizu_meus_pacotes();
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: anon leu brizu_meus_pacotes';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  PERFORM pg_temp.sem_sub();
  BEGIN
    PERFORM * FROM public.brizu_meus_pacotes();
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: JWT sem sub leu brizu_meus_pacotes';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    PERFORM pg_temp.confere(SQLERRM LIKE '%entre na sua conta%', 'JWT sem sub: mensagem errada: ' || SQLERRM);
  END;
END $$;

ROLLBACK;
