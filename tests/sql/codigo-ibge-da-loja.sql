-- Código IBGE do município da loja (20261124002730).
--
-- Pela API de verdade: session_user = authenticator (SET SESSION
-- AUTHORIZATION), papel authenticated (ou anon) e o JWT de cada pessoa. Prova:
--   * a lista do IBGE está inteira (5.571) e anon e authenticated a leem, sem
--     gravar;
--   * a dona grava cidade e UF em texto e o código vem do ÚNICO município com o
--     mesmo nome normalizado (sem acento, maiúsculas, espaços e hífen);
--   * cidade sem par exato ("SP capital", município de outra UF) deixa o código
--     nulo: nunca adivinha;
--   * a dona escolhe o código e cidade e UF viram as oficiais;
--   * código inexistente é recusado; quem não é da loja não muda a loja;
--   * trocar só a cidade (sem código) recalcula; mexer em outra coluna não;
--   * salvar de novo com o código nulo e a mesma cidade não apaga o código;
--   * trocar só a UF não casa homônimo de outra UF (fica nulo e a tela pede);
--   * loja nova, criada pelo servidor (a API não cria mais: 20261124003330), já
--     nasce com o código e o nome oficial.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid, _papel text DEFAULT 'authenticated') RETURNS void
LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN _uid IS NULL THEN json_build_object('role', 'anon')::text
         ELSE json_build_object('sub', _uid, 'role', _papel)::text END, true);
  SET SESSION AUTHORIZATION authenticator;
  IF _uid IS NULL THEN SET LOCAL ROLE anon;
  ELSIF _papel = 'service_role' THEN SET LOCAL ROLE service_role;
  ELSE SET LOCAL ROLE authenticated; END IF;
END $f$;

CREATE FUNCTION pg_temp.volta() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
END $f$;

-- grava cidade/UF (e o código, se vier) como a dona; devolve 'codigo|cidade|uf' ou o erro
CREATE FUNCTION pg_temp.grava(_uid uuid, _loja uuid, _cidade text, _uf text, _codigo integer DEFAULT NULL,
                              _com_codigo boolean DEFAULT false) RETURNS text
LANGUAGE plpgsql AS $f$
DECLARE
  v text;
  n int;
BEGIN
  PERFORM pg_temp.como(_uid);
  BEGIN
    IF _com_codigo THEN
      UPDATE public.shops SET city = _cidade, state = _uf, codigo_ibge = _codigo WHERE id = _loja;
    ELSE
      UPDATE public.shops SET city = _cidade, state = _uf WHERE id = _loja;
    END IF;
    GET DIAGNOSTICS n = ROW_COUNT;
    v := CASE WHEN n = 0 THEN 'nada' ELSE NULL END;
  EXCEPTION WHEN OTHERS THEN
    v := 'erro:' || SQLSTATE;
  END;
  PERFORM pg_temp.volta();
  IF v IS NOT NULL THEN RETURN v; END IF;
  SELECT coalesce(codigo_ibge::text, 'nulo') || '|' || coalesce(city, '') || '|' || coalesce(state, '')
    INTO v FROM public.shops WHERE id = _loja;
  RETURN v;
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_outra constant uuid := gen_random_uuid();
  v_loja uuid;
  v_res text;
  v_n bigint;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'prova-2730-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_outra]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova 2730', 'prova-2730-' || replace(v_dona::text, '-', ''),
          'active', now() + interval '7 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  SET LOCAL session_replication_role = origin;

  -- 1) a lista inteira, lida por anon e authenticated, sem gravação
  PERFORM pg_temp.como(NULL);
  SELECT count(*) INTO v_n FROM public.brizu_municipios;
  PERFORM pg_temp.volta();
  IF v_n <> 5571 THEN
    RAISE EXCEPTION 'anon devia ler os 5571 municípios, leu %', v_n;
  END IF;
  PERFORM pg_temp.como(v_dona);
  SELECT count(*) INTO v_n FROM public.brizu_municipios WHERE uf = 'SP';
  BEGIN
    INSERT INTO public.brizu_municipios (codigo_ibge, nome, uf) VALUES (9999999, 'Inventada', 'SP');
    v_res := 'gravou';
  EXCEPTION WHEN insufficient_privilege THEN
    v_res := 'barrado';
  END;
  PERFORM pg_temp.volta();
  IF v_n <> 645 OR v_res <> 'barrado' THEN
    RAISE EXCEPTION 'authenticated devia ler 645 de SP e não gravar, veio % e %', v_n, v_res;
  END IF;

  -- 2) texto casa com um único município (acento, maiúsculas, espaços, hífen)
  v_res := pg_temp.grava(v_dona, v_loja, 'Campinas', 'SP');
  IF v_res <> '3509502|Campinas|SP' THEN
    RAISE EXCEPTION 'Campinas/SP devia dar 3509502, veio %', v_res;
  END IF;
  v_res := pg_temp.grava(v_dona, v_loja, '  SAO   PAULO ', 'sp');
  IF v_res <> '3550308|São Paulo|SP' THEN
    RAISE EXCEPTION 'SAO PAULO/sp devia dar 3550308 com nome e UF oficiais, veio %', v_res;
  END IF;
  v_res := pg_temp.grava(v_dona, v_loja, 'SÃO PAULO', 'SP');
  IF split_part(v_res, '|', 1) <> '3550308' THEN
    RAISE EXCEPTION 'SÃO PAULO (maiúsculas com acento)/SP devia dar 3550308, veio %', v_res;
  END IF;
  v_res := pg_temp.grava(v_dona, v_loja, 'Embu Guaçu', 'SP');
  IF split_part(v_res, '|', 1) <> '3515103' THEN
    RAISE EXCEPTION 'Embu Guaçu (sem hífen)/SP devia dar 3515103 (Embu-Guaçu), veio %', v_res;
  END IF;

  -- 3) sem par exato: nulo, nunca adivinha
  v_res := pg_temp.grava(v_dona, v_loja, 'SP capital', 'SP');
  IF split_part(v_res, '|', 1) <> 'nulo' THEN
    RAISE EXCEPTION 'SP capital devia deixar o código nulo, veio %', v_res;
  END IF;
  v_res := pg_temp.grava(v_dona, v_loja, 'Campinas', 'RJ');
  IF split_part(v_res, '|', 1) <> 'nulo' THEN
    RAISE EXCEPTION 'Campinas/RJ (não existe) devia deixar nulo, veio %', v_res;
  END IF;

  -- 4) a dona escolhe o código: cidade e UF viram as oficiais
  v_res := pg_temp.grava(v_dona, v_loja, 'SP capital', 'SP', 3550308, true);
  IF v_res <> '3550308|São Paulo|SP' THEN
    RAISE EXCEPTION 'escolher 3550308 devia dar São Paulo/SP, veio %', v_res;
  END IF;

  -- 4b) a tela salva de novo com o código nulo e a mesma cidade: o código fica
  v_res := pg_temp.grava(v_dona, v_loja, 'São Paulo', 'SP', NULL, true);
  IF v_res <> '3550308|São Paulo|SP' THEN
    RAISE EXCEPTION 'salvar de novo com código nulo e a mesma cidade devia manter 3550308, veio %', v_res;
  END IF;

  -- 5) código inexistente é recusado; outra pessoa não muda a loja
  v_res := pg_temp.grava(v_dona, v_loja, 'São Paulo', 'SP', 9999999, true);
  IF v_res <> 'erro:23503' THEN
    RAISE EXCEPTION 'código inexistente devia dar 23503, veio %', v_res;
  END IF;
  v_res := pg_temp.grava(v_outra, v_loja, 'Campinas', 'SP');
  IF v_res <> 'nada' THEN
    RAISE EXCEPTION 'quem não é da loja não podia mudar a loja, veio %', v_res;
  END IF;
  IF (SELECT codigo_ibge FROM public.shops WHERE id = v_loja) <> 3550308 THEN
    RAISE EXCEPTION 'a loja devia continuar em 3550308';
  END IF;

  -- 5b) só a UF muda (homônimo em outra UF): não casa sozinho, fica nulo
  v_res := pg_temp.grava(v_dona, v_loja, 'Bom Jesus', 'RS');
  IF split_part(v_res, '|', 1) = 'nulo' THEN
    RAISE EXCEPTION 'Bom Jesus/RS devia casar, veio %', v_res;
  END IF;
  v_res := pg_temp.grava(v_dona, v_loja, 'Bom Jesus', 'PI');
  IF split_part(v_res, '|', 1) <> 'nulo' THEN
    RAISE EXCEPTION 'trocar só a UF (Bom Jesus RS -> PI) devia deixar nulo, veio %', v_res;
  END IF;
  v_res := pg_temp.grava(v_dona, v_loja, 'São Paulo', 'SP', 3550308, true);
  IF v_res <> '3550308|São Paulo|SP' THEN
    RAISE EXCEPTION 'voltar a São Paulo/SP devia dar 3550308, veio %', v_res;
  END IF;
  -- a mesma UF em minúsculas não conta como troca de UF
  v_res := pg_temp.grava(v_dona, v_loja, 'São Paulo', ' sp ');
  IF v_res <> '3550308|São Paulo|SP' THEN
    RAISE EXCEPTION 'a mesma UF em minúsculas não podia apagar o código e fica SP, veio %', v_res;
  END IF;
  -- UF antes vazia: preencher casa a cidade que já estava lá
  v_res := pg_temp.grava(v_dona, v_loja, 'Campinas', '');
  v_res := pg_temp.grava(v_dona, v_loja, 'Campinas', 'SP');
  IF split_part(v_res, '|', 1) <> '3509502' THEN
    RAISE EXCEPTION 'preencher a UF que estava vazia devia casar Campinas/SP, veio %', v_res;
  END IF;
  v_res := pg_temp.grava(v_dona, v_loja, 'São Paulo', 'SP', 3550308, true);

  IF v_res <> '3550308|São Paulo|SP' THEN
    RAISE EXCEPTION 'voltar a São Paulo/SP devia dar 3550308, veio %', v_res;
  END IF;

  -- 6) mexer em outra coluna não recalcula; trocar a cidade recalcula
  PERFORM pg_temp.como(v_dona);
  UPDATE public.shops SET name = 'Prova 2730 nova' WHERE id = v_loja;
  PERFORM pg_temp.volta();
  IF (SELECT codigo_ibge FROM public.shops WHERE id = v_loja) <> 3550308 THEN
    RAISE EXCEPTION 'mudar o nome não podia mexer no código';
  END IF;
  v_res := pg_temp.grava(v_dona, v_loja, 'Brasília', 'DF');
  IF split_part(v_res, '|', 1) <> '5300108' THEN
    RAISE EXCEPTION 'Brasília/DF devia dar 5300108, veio %', v_res;
  END IF;

  -- 7) loja nova, criada pelo servidor (gatilho no INSERT): casa e põe o nome oficial
  PERFORM pg_temp.como(v_outra, 'service_role');
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone, city, state)
  VALUES (ARRAY['barbearia'], v_outra, 'Prova 2730 B', 'prova-2730-b-' || replace(v_outra::text, '-', ''), 'active',
          now() + interval '7 days', 'America/Sao_Paulo', 'campinas', 'sp')
  RETURNING coalesce(codigo_ibge::text, 'nulo') || '|' || city || '|' || state INTO v_res;
  PERFORM pg_temp.volta();
  IF v_res <> '3509502|Campinas|SP' THEN
    RAISE EXCEPTION 'loja nova campinas/sp devia nascer com 3509502|Campinas|SP, veio %', v_res;
  END IF;

  RAISE NOTICE 'codigo-ibge-da-loja: OK';
END $$;

ROLLBACK;
