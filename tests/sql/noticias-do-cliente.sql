-- Notícias do estabelecimento (itens 1.211; 20261124003692), por persona, com estabelecimento fora da vitrine:
--   * a cliente vê as vigentes de onde é cliente; nunca desligada, vencida, agendada nem de onde não é cliente;
--   * conta sem ficha e visitante não veem nada;
--   * perfil escondido pela plataforma não entrega notícia nem à cliente, e não descobre que ele foi escondido quem não é cliente
--     nem quem herdou o número e só tem a ficha ligada pelo telefone, sem confirmação.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.escondida(_uid uuid, _loja uuid) RETURNS boolean LANGUAGE plpgsql AS $f$
DECLARE v boolean;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v := public.brizu_loja_escondida(_loja);
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

CREATE FUNCTION pg_temp.titulos(_uid uuid) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  IF _uid IS NULL THEN
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
    EXECUTE 'SET LOCAL ROLE anon';
  ELSE
    PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
  END IF;
  SELECT coalesce(string_agg(n.title, ',' ORDER BY n.title), '') INTO v FROM public.shop_news n WHERE n.title LIKE '3692 %';
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid();
  v_cliente uuid := gen_random_uuid();
  v_estranho uuid := gen_random_uuid();
  v_herdeiro uuid := gen_random_uuid();
  v_ficha uuid := gen_random_uuid();
  v_loja uuid := gen_random_uuid();
  v_outra uuid := gen_random_uuid();
  v text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT u, '3692-' || u || '@teste.invalid' FROM unnest(ARRAY[v_dona, v_cliente, v_estranho, v_herdeiro]) u;
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, marketplace_visible, ramos)
  SELECT l, v_dona, 'Teste 3692', 'teste-3692-' || l, 'America/Sao_Paulo', false, ARRAY['barbearia'] FROM unnest(ARRAY[v_loja, v_outra]) l;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente 3692', '11933336920', v_cliente);
  INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id, created_at) VALUES (v_ficha, v_loja, 'Antiga 3692', '11933336921', v_herdeiro, now() - interval '200 days');
  INSERT INTO private.brizu_ficha_ligada (client_id, user_id, ligada_em, so_telefone, confirmada_em) VALUES (v_ficha, v_herdeiro, now(), true, NULL);
  INSERT INTO public.shop_news (shop_id, title, active, published_at, expires_at) VALUES
    (v_loja, '3692 vale', true, NULL, NULL),
    (v_loja, '3692 desligada', false, NULL, NULL),
    (v_loja, '3692 vencida', true, now() - interval '2 days', now() - interval '1 day'),
    (v_loja, '3692 agendada', true, now() + interval '1 day', NULL),
    (v_outra, '3692 de outra', true, NULL, NULL);
  SET LOCAL session_replication_role = origin;

  v := pg_temp.titulos(v_cliente);
  IF v <> '3692 vale' THEN RAISE EXCEPTION 'cliente viu: %', v; END IF;
  v := pg_temp.titulos(v_estranho);
  IF v <> '' THEN RAISE EXCEPTION 'conta sem ficha viu: %', v; END IF;
  v := pg_temp.titulos(NULL);
  IF v <> '' THEN RAISE EXCEPTION 'visitante viu: %', v; END IF;

  v := pg_temp.titulos(v_herdeiro);
  IF v <> '' THEN RAISE EXCEPTION 'quem herdou o número leu notícia: %', v; END IF;

  INSERT INTO private.perfis_escondidos (profile_id, shop_id, slug, bloqueia_agendamento, motivo, o_que_corrigir, escondido_por)
  VALUES (gen_random_uuid(), v_loja, 'teste-3692', false, 'golpe', 'Prova da notícia escondida.', v_dona);
  v := pg_temp.titulos(v_cliente);
  IF v <> '' THEN RAISE EXCEPTION 'cliente viu notícia de perfil escondido: %', v; END IF;
  IF NOT pg_temp.escondida(v_cliente, v_loja) THEN RAISE EXCEPTION 'para a cliente a função não respondeu sim'; END IF;
  IF pg_temp.escondida(v_estranho, v_loja) THEN RAISE EXCEPTION 'quem não é cliente descobriu o perfil escondido'; END IF;
  IF pg_temp.escondida(v_herdeiro, v_loja) THEN RAISE EXCEPTION 'quem herdou o número descobriu o perfil escondido'; END IF;
  v := pg_temp.titulos(v_herdeiro);
  IF v <> '' THEN RAISE EXCEPTION 'quem herdou o número leu notícia de perfil escondido: %', v; END IF;
  v := pg_temp.titulos(v_estranho);
  IF v <> '' THEN RAISE EXCEPTION 'conta sem ficha leu notícia de perfil escondido: %', v; END IF;
END $$;

ROLLBACK;
