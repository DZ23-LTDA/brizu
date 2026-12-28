-- Ficha do cliente por ramo (migração 20261124003176), por papel, pela API de verdade (sessão authenticator).
--   brizu_ficha_ler / brizu_ficha_gravar / brizu_ficha_sinais / brizu_ficha_config_*:
--     dona, admin e gerente leem e gravam; a recepção só recebe "tem_alerta" (nunca o conteúdo, nem qual
--     alerta) e nunca grava, mesmo com a leitura liberada pela dona; o profissional só dos clientes com
--     atendimento com ele (últimos 90 dias, ou próximos 7; cancelado e falta não contam; sai da loja = perde);
--     super_admin, conta de cliente, gente de outra loja e quem não tem papel recebem NAO_ENCONTRADO, iguais;
--     anon não executa. Alertas são calculados no banco; validação recusa bloco que o ramo não tem,
--     campo desconhecido, tipo errado, texto grande, versão desconhecida; toda leitura/gravação de conteúdo
--     deixa linha em ficha_acessos; a ficha é imutável e a linha tem de ser da loja do cliente.
-- A revogação do grant direto das tabelas de saúde é da migração 20261124003142 (fatia 0), não deste teste.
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
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
-- ficha de saúde válida para a loja de estética (saúde + pele + corpo)
CREATE FUNCTION pg_temp.ficha(_blocos jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $f$
  SELECT jsonb_build_object('versao_formulario', 1, 'blocos', _blocos)
$f$;
-- contagem de acessos com os privilégios de quem criou o teste (a sessão da prova não lê a tabela)
CREATE FUNCTION pg_temp.acessos(_user uuid, _papel text, _acao text) RETURNS int LANGUAGE sql SECURITY DEFINER AS $f$
  SELECT count(*)::int FROM public.ficha_acessos
   WHERE user_id = _user AND (_papel IS NULL OR papel = _papel) AND (_acao IS NULL OR acao = _acao)
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.anonimo(), pg_temp.confere(boolean, text),
  pg_temp.id(text), pg_temp.ficha(jsonb), pg_temp.acessos(uuid, text, text) TO PUBLIC;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_admin uuid := gen_random_uuid(); v_gerente uuid := gen_random_uuid();
  v_recep uuid := gen_random_uuid(); v_prof_hoje uuid := gen_random_uuid(); v_prof_sem uuid := gen_random_uuid();
  v_prof_cancel uuid := gen_random_uuid(); v_prof_6d uuid := gen_random_uuid(); v_prof_8d uuid := gen_random_uuid();
  v_prof_passado uuid := gen_random_uuid(); v_prof_89d uuid := gen_random_uuid(); v_prof_falta uuid := gen_random_uuid(); v_super uuid := gen_random_uuid(); v_conta_cli uuid := gen_random_uuid();
  v_dona_b uuid := gen_random_uuid(); v_dona_r uuid := gen_random_uuid(); v_solto uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_loja_r uuid; v_serv uuid; v_cli uuid; v_cli_b uuid; v_cli_arq uuid; v_cli_anon uuid;
  v_cli_r uuid; v_versao_b uuid; v_p_hoje uuid; v_p_sem uuid; v_p_cancel uuid; v_p_6d uuid; v_p_8d uuid; v_p_passado uuid; v_p_89d uuid; v_p_falta uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT x, 'prova-ficha-' || x || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_admin, v_gerente, v_recep, v_prof_hoje, v_prof_sem, v_prof_cancel, v_prof_6d,
                      v_prof_8d, v_prof_passado, v_prof_89d, v_prof_falta, v_super, v_conta_cli, v_dona_b, v_dona_r, v_solto]) AS x;
  INSERT INTO public.profiles (id, full_name) VALUES (v_dona, 'Dona Prova'), (v_gerente, 'Gerente Prova')
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.user_roles (user_id, role) VALUES (v_super, 'super_admin');
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, ramos)
  VALUES (v_dona, 'Prova ficha A', 'prova-ficha-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days',
          ARRAY['estetica'])
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, ramos)
  VALUES (v_dona_b, 'Prova ficha B', 'prova-ficha-b-' || replace(v_dona_b::text, '-', ''), now() + interval '10 days',
          ARRAY['salao'])
  RETURNING id INTO v_loja_b;
  -- loja R: assinatura cancelada = modo leitura
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, plan_status, ramos)
  VALUES (v_dona_r, 'Prova ficha R', 'prova-ficha-r-' || replace(v_dona_r::text, '-', ''), NULL, 'canceled',
          ARRAY['estetica'])
  RETURNING id INTO v_loja_r;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'),
    (v_loja, v_recep, 'reception'), (v_loja, v_prof_hoje, 'professional'), (v_loja, v_prof_sem, 'professional'),
    (v_loja, v_prof_cancel, 'professional'), (v_loja, v_prof_6d, 'professional'), (v_loja, v_prof_8d, 'professional'),
    (v_loja, v_prof_passado, 'professional'), (v_loja, v_prof_89d, 'professional'),
    (v_loja, v_prof_falta, 'professional'), (v_loja_b, v_dona_b, 'owner'), (v_loja_r, v_dona_r, 'owner');
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Hoje', v_prof_hoje, true) RETURNING id INTO v_p_hoje;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Sem', v_prof_sem, true) RETURNING id INTO v_p_sem;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Cancelado', v_prof_cancel, true) RETURNING id INTO v_p_cancel;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Seis dias', v_prof_6d, true) RETURNING id INTO v_p_6d;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Oito dias', v_prof_8d, true) RETURNING id INTO v_p_8d;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Passado', v_prof_passado, true) RETURNING id INTO v_p_passado;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, '89 dias', v_prof_89d, true) RETURNING id INTO v_p_89d;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Falta', v_prof_falta, true) RETURNING id INTO v_p_falta;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Limpeza', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente A', '11900000501', v_conta_cli) RETURNING id INTO v_cli;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_b, 'Cliente B', '11900000502') RETURNING id INTO v_cli_b;
  INSERT INTO public.clients (shop_id, name, phone, archived_at) VALUES (v_loja, 'Cliente arquivada', '11900000503', now()) RETURNING id INTO v_cli_arq;
  INSERT INTO public.clients (shop_id, name, phone, anonimizada_em) VALUES (v_loja, 'Cliente anonimizada', '11900000504', now()) RETURNING id INTO v_cli_anon;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_r, 'Cliente R', '11900000505') RETURNING id INTO v_cli_r;
  -- atendimentos da cliente A: hoje (v_p_hoje), cancelado (v_p_cancel), +6 dias, +8 dias, -100 dias (passado), -89 dias e falta de ontem
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price) VALUES
    (v_loja, v_p_hoje, v_serv, v_cli, now() + interval '1 hour', now() + interval '2 hours', 'confirmed', 80),
    (v_loja, v_p_cancel, v_serv, v_cli, now() + interval '1 day', now() + interval '1 day 1 hour', 'canceled', 80),
    (v_loja, v_p_6d, v_serv, v_cli, now() + interval '6 days', now() + interval '6 days 1 hour', 'confirmed', 80),
    (v_loja, v_p_8d, v_serv, v_cli, now() + interval '8 days', now() + interval '8 days 1 hour', 'confirmed', 80),
    (v_loja, v_p_passado, v_serv, v_cli, now() - interval '100 days', now() - interval '100 days' + interval '1 hour', 'completed', 80),
    (v_loja, v_p_89d, v_serv, v_cli, now() - interval '89 days', now() - interval '89 days' + interval '1 hour', 'completed', 80),
    (v_loja, v_p_falta, v_serv, v_cli, now() - interval '1 day', now() - interval '1 day' + interval '1 hour', 'no_show', 80);

  INSERT INTO public.aesthetic_anamnesis (shop_id, client_id, answers) VALUES (v_loja_b, v_cli_b, '{}'::jsonb)
    RETURNING id INTO v_versao_b;
  INSERT INTO ids VALUES
    ('versao_b', v_versao_b), ('dona', v_dona), ('admin', v_admin), ('gerente', v_gerente), ('recepcao', v_recep),
    ('prof_hoje', v_prof_hoje), ('prof_sem', v_prof_sem), ('prof_cancel', v_prof_cancel), ('prof_6d', v_prof_6d),
    ('prof_8d', v_prof_8d), ('prof_passado', v_prof_passado), ('prof_89d', v_prof_89d), ('prof_falta', v_prof_falta), ('super', v_super), ('conta_cli', v_conta_cli),
    ('dona_b', v_dona_b), ('dona_r', v_dona_r), ('solto', v_solto),
    ('loja', v_loja), ('loja_b', v_loja_b), ('loja_r', v_loja_r), ('cli', v_cli), ('cli_b', v_cli_b),
    ('cli_arq', v_cli_arq), ('cli_anon', v_cli_anon), ('cli_r', v_cli_r);
  SET LOCAL session_replication_role = origin;
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;

-- ---- 1. anon não executa nenhuma das RPCs
DO $$
DECLARE r jsonb; n int := 0; f text;
BEGIN
  PERFORM pg_temp.anonimo();
  FOREACH f IN ARRAY ARRAY['ler', 'gravar', 'sinais', 'config_ler', 'config_gravar'] LOOP
    BEGIN
      IF f = 'ler' THEN r := public.brizu_ficha_ler(pg_temp.id('cli'));
      ELSIF f = 'gravar' THEN r := public.brizu_ficha_gravar(pg_temp.id('cli'), pg_temp.ficha('{"saude":{}}'));
      ELSIF f = 'sinais' THEN r := public.brizu_ficha_sinais(ARRAY[pg_temp.id('cli')]);
      ELSIF f = 'config_ler' THEN r := public.brizu_ficha_config_ler(pg_temp.id('loja'));
      ELSE r := public.brizu_ficha_config_gravar(pg_temp.id('loja'), true);
      END IF;
      n := n + 1;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RESET ROLE;
  PERFORM pg_temp.confere(n = 0, 'anon executou ' || n || ' das RPCs da ficha');
END $$;

-- ---- 2. a gestão grava e lê (dona, admin, gerente); alerta nasce do campo estruturado, não do texto livre
DO $$
DECLARE r jsonb; papel text;
BEGIN
  FOREACH papel IN ARRAY ARRAY['dona', 'admin', 'gerente'] LOOP
    PERFORM pg_temp.como(pg_temp.id(papel));
    r := public.brizu_ficha_gravar(pg_temp.id('cli'), pg_temp.ficha(jsonb_build_object(
      'saude', jsonb_build_object('alergias', jsonb_build_array('látex'), 'diabetes', true, 'gestante', false,
                                   'observacao', 'anticoagulante e marca-passo no texto livre'))));
    RESET ROLE;
    PERFORM pg_temp.confere((r ->> 'ok')::boolean AND r -> 'alertas' = '["alergia","diabetes"]'::jsonb,
      papel || ' deveria gravar e o banco calcular só alergia e diabetes, veio ' || r::text);
  END LOOP;
  -- 3 versões; a vigente é a última; todas com quem gravou
  PERFORM pg_temp.como(pg_temp.id('gerente'));
  r := public.brizu_ficha_ler(pg_temp.id('cli'));
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'conteudo')::boolean AND (r ->> 'pode_gravar')::boolean,
    'gerente deveria ler o conteúdo e poder gravar: ' || r::text);
  PERFORM pg_temp.confere(jsonb_array_length(r -> 'versoes') = 3, 'deveria haver 3 versões, veio ' || (r -> 'versoes')::text);
  PERFORM pg_temp.confere(r #>> '{ficha,respostas,blocos,saude,diabetes}' = 'true' AND r #>> '{ficha,origem}' = 'equipe',
    'a ficha vigente veio errada: ' || r::text);
END $$;

-- a versão antiga se lê pelo id; id de versão de outra ficha não
DO $$
DECLARE r jsonb; v_antiga uuid;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_ler(pg_temp.id('cli'));
  v_antiga := (r -> 'versoes' -> -1 ->> 'id')::uuid;
  r := public.brizu_ficha_ler(pg_temp.id('cli'), v_antiga);
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND r #>> '{ficha,id}' = v_antiga::text, 'a versão antiga deveria abrir: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_ler(pg_temp.id('cli'), pg_temp.id('versao_b'));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'NAO_ENCONTRADO', 'versão de outra ficha deveria ser NAO_ENCONTRADO: ' || r::text);
END $$;

-- ---- 3. recepção: só o sinal; nunca o conteúdo; nunca grava
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  r := public.brizu_ficha_ler(pg_temp.id('cli'));
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'conteudo')::boolean IS FALSE AND (r ->> 'tem_alerta')::boolean
    AND NOT (r ? 'ficha') AND NOT (r ? 'versoes') AND r::text NOT ILIKE '%diabetes%' AND r::text NOT ILIKE '%alergia%',
    'recepção deveria receber só tem_alerta, sem conteúdo nem nome do alerta: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  r := public.brizu_ficha_gravar(pg_temp.id('cli'), pg_temp.ficha('{"saude":{}}'));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'SEM_PERMISSAO', 'recepção não grava: ' || r::text);
  -- a consulta da recepção deixa registro de "sinal" (não viu conteúdo, então nunca "ler")
  PERFORM pg_temp.confere(pg_temp.acessos(pg_temp.id('recepcao'), 'recepcao', 'sinal') >= 1
    AND pg_temp.acessos(pg_temp.id('recepcao'), NULL, 'ler') = 0 AND pg_temp.acessos(pg_temp.id('recepcao'), NULL, 'gravar') = 0,
    'a recepção sem leitura liberada deixa registro de sinal, nunca de leitura nem de gravação');
END $$;

-- cliente sem ficha nenhuma: tem_alerta falso
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  r := public.brizu_ficha_ler(pg_temp.id('cli_arq'));
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'tem_alerta')::boolean IS FALSE, 'sem ficha, sem alerta: ' || r::text);
END $$;

-- ---- 4. a dona libera a leitura da recepção; a escrita continua negada; só a dona decide
DO $$
DECLARE r jsonb; papel text;
BEGIN
  FOREACH papel IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'prof_hoje'] LOOP
    PERFORM pg_temp.como(pg_temp.id(papel));
    r := public.brizu_ficha_config_gravar(pg_temp.id('loja'), true);
    RESET ROLE;
    PERFORM pg_temp.confere(r ->> 'code' IN ('SEM_PERMISSAO', 'NAO_ENCONTRADO'),
      papel || ' não decide a configuração da ficha: ' || r::text);
  END LOOP;
  PERFORM pg_temp.como(pg_temp.id('gerente'));
  r := public.brizu_ficha_config_ler(pg_temp.id('loja'));
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'recepcao_le')::boolean IS FALSE, 'padrão: recepção não lê: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  r := public.brizu_ficha_config_ler(pg_temp.id('loja'));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'NAO_ENCONTRADO', 'recepção não lê a configuração: ' || r::text);

  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_config_gravar(pg_temp.id('loja'), true);
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'a dona deveria liberar: ' || r::text);

  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  r := public.brizu_ficha_ler(pg_temp.id('cli'));
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'conteudo')::boolean AND r #>> '{ficha,respostas,blocos,saude,diabetes}' = 'true'
    AND (r ->> 'pode_gravar')::boolean IS FALSE, 'liberada, a recepção lê e não grava: ' || r::text);
  PERFORM pg_temp.confere(pg_temp.acessos(pg_temp.id('recepcao'), 'recepcao_liberada', 'ler') = 1,
    'a leitura liberada da recepção deve deixar registro de acesso');
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  r := public.brizu_ficha_gravar(pg_temp.id('cli'), pg_temp.ficha('{"saude":{}}'));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'SEM_PERMISSAO', 'mesmo liberada, a recepção não grava: ' || r::text);

  -- a dona desfaz
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_config_gravar(pg_temp.id('loja'), false);
  RESET ROLE;
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  r := public.brizu_ficha_ler(pg_temp.id('cli'));
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'conteudo')::boolean IS FALSE, 'desfeita a liberação, a recepção volta a só o sinal: ' || r::text);
END $$;

-- ---- 5. profissional: só dos clientes com atendimento com ele
DO $$
DECLARE r jsonb; papel text; esperado text;
BEGIN
  -- com atendimento hoje, daqui a 6 dias ou há 89 dias: lê e grava
  FOREACH papel IN ARRAY ARRAY['prof_hoje', 'prof_6d', 'prof_89d'] LOOP
    PERFORM pg_temp.como(pg_temp.id(papel));
    r := public.brizu_ficha_ler(pg_temp.id('cli'));
    RESET ROLE;
    PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'conteudo')::boolean, papel || ' deveria ler: ' || r::text);
    PERFORM pg_temp.como(pg_temp.id(papel));
    r := public.brizu_ficha_gravar(pg_temp.id('cli'), pg_temp.ficha('{"saude":{"gestante":true}}'));
    RESET ROLE;
    PERFORM pg_temp.confere((r ->> 'ok')::boolean AND r -> 'alertas' = '["gestante"]'::jsonb, papel || ' deveria gravar: ' || r::text);
  END LOOP;
  -- sem atendimento, cancelado, falta, o último há 100 dias, ou só a 8 dias: nada (e a resposta é igual à de cliente inexistente)
  FOREACH papel IN ARRAY ARRAY['prof_sem', 'prof_cancel', 'prof_falta', 'prof_passado', 'prof_8d'] LOOP
    PERFORM pg_temp.como(pg_temp.id(papel));
    r := public.brizu_ficha_ler(pg_temp.id('cli'));
    RESET ROLE;
    PERFORM pg_temp.confere(r = '{"ok": false, "code": "NAO_ENCONTRADO"}'::jsonb, papel || ' não deveria ler: ' || r::text);
    PERFORM pg_temp.como(pg_temp.id(papel));
    r := public.brizu_ficha_gravar(pg_temp.id('cli'), pg_temp.ficha('{"saude":{}}'));
    RESET ROLE;
    PERFORM pg_temp.confere(r = '{"ok": false, "code": "NAO_ENCONTRADO"}'::jsonb, papel || ' não deveria gravar: ' || r::text);
  END LOOP;
  PERFORM pg_temp.como(pg_temp.id('prof_hoje'));
  r := public.brizu_ficha_ler(gen_random_uuid());
  RESET ROLE;
  PERFORM pg_temp.confere(r = '{"ok": false, "code": "NAO_ENCONTRADO"}'::jsonb, 'cliente inexistente = mesma resposta: ' || r::text);

  -- sai da loja: perde na hora (regra calculada)
  RESET SESSION AUTHORIZATION;
  DELETE FROM public.shop_members WHERE user_id = pg_temp.id('prof_hoje') AND shop_id = pg_temp.id('loja');
  SET LOCAL SESSION AUTHORIZATION authenticator;
  PERFORM pg_temp.como(pg_temp.id('prof_hoje'));
  r := public.brizu_ficha_ler(pg_temp.id('cli'));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'NAO_ENCONTRADO', 'quem saiu da loja perde o acesso: ' || r::text);
END $$;

-- ---- 6. quem não tem papel: super_admin, conta de cliente, outra loja, solto
DO $$
DECLARE r jsonb; papel text;
BEGIN
  FOREACH papel IN ARRAY ARRAY['super', 'conta_cli', 'dona_b', 'solto'] LOOP
    PERFORM pg_temp.como(pg_temp.id(papel));
    r := public.brizu_ficha_ler(pg_temp.id('cli'));
    RESET ROLE;
    PERFORM pg_temp.confere(r = '{"ok": false, "code": "NAO_ENCONTRADO"}'::jsonb, papel || ' não deveria ler: ' || r::text);
    PERFORM pg_temp.como(pg_temp.id(papel));
    r := public.brizu_ficha_gravar(pg_temp.id('cli'), pg_temp.ficha('{"saude":{}}'));
    RESET ROLE;
    PERFORM pg_temp.confere(r = '{"ok": false, "code": "NAO_ENCONTRADO"}'::jsonb, papel || ' não deveria gravar: ' || r::text);
    PERFORM pg_temp.como(pg_temp.id(papel));
    r := public.brizu_ficha_sinais(ARRAY[pg_temp.id('cli')]);
    RESET ROLE;
    PERFORM pg_temp.confere(r -> 'com_alerta' = '[]'::jsonb, papel || ' não deveria ver sinal: ' || r::text);
  END LOOP;
  -- a dona da loja A não lê o cliente da loja B
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_ler(pg_temp.id('cli_b'));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'NAO_ENCONTRADO', 'dona de outra loja: ' || r::text);
END $$;

-- ---- 7. sinais do cartão da agenda
DO $$
DECLARE r jsonb; papel text;
BEGIN
  FOREACH papel IN ARRAY ARRAY['dona', 'recepcao', 'prof_6d'] LOOP
    PERFORM pg_temp.como(pg_temp.id(papel));
    r := public.brizu_ficha_sinais(ARRAY[pg_temp.id('cli'), pg_temp.id('cli_b'), pg_temp.id('cli_arq')]);
    RESET ROLE;
    PERFORM pg_temp.confere(r -> 'com_alerta' = jsonb_build_array(pg_temp.id('cli')),
      papel || ' deveria ver o sinal só da cliente A: ' || r::text);
  END LOOP;
  PERFORM pg_temp.como(pg_temp.id('prof_sem'));
  r := public.brizu_ficha_sinais(ARRAY[pg_temp.id('cli')]);
  RESET ROLE;
  PERFORM pg_temp.confere(r -> 'com_alerta' = '[]'::jsonb, 'profissional sem atendimento não vê sinal: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_sinais((SELECT array_agg(gen_random_uuid()) FROM generate_series(1, 201)));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'DADOS_INVALIDOS', 'mais de 200 ids: ' || r::text);
  -- cada sinal entregue deixa registro, no máximo um por pessoa, ficha e hora
  PERFORM pg_temp.confere(pg_temp.acessos(pg_temp.id('prof_6d'), 'profissional', 'sinal') = 1,
    'o sinal entregue ao profissional deve deixar um registro, veio ' || pg_temp.acessos(pg_temp.id('prof_6d'), 'profissional', 'sinal'));
  PERFORM pg_temp.como(pg_temp.id('prof_6d'));
  r := public.brizu_ficha_sinais(ARRAY[pg_temp.id('cli')]);
  RESET ROLE;
  PERFORM pg_temp.confere(pg_temp.acessos(pg_temp.id('prof_6d'), 'profissional', 'sinal') = 1,
    'repetir o sinal na mesma hora não deve criar outro registro');
  PERFORM pg_temp.confere(pg_temp.acessos(pg_temp.id('prof_sem'), NULL, NULL) = 0,
    'quem não vê o sinal não deixa registro');
END $$;

-- ---- 8. validação: nada é gravado pela metade
DO $$
DECLARE r jsonb; antes int; depois int; caso record;
BEGIN
  RESET SESSION AUTHORIZATION;
  SELECT count(*) INTO antes FROM public.aesthetic_anamnesis WHERE client_id = pg_temp.id('cli');
  SET LOCAL SESSION AUTHORIZATION authenticator;
  FOR caso IN SELECT * FROM (VALUES
    ('bloco que o ramo não tem', pg_temp.ficha('{"saude":{},"cabelo":{}}'), 'BLOCO_NAO_EXISTE'),
    ('sem saúde', pg_temp.ficha('{"pele":{}}'), 'SAUDE_OBRIGATORIA'),
    ('campo desconhecido', pg_temp.ficha('{"saude":{"inventado":true}}'), 'BLOCO_INVALIDO'),
    ('tipo errado', pg_temp.ficha('{"saude":{"diabetes":"sim"}}'), 'BLOCO_INVALIDO'),
    ('texto grande', pg_temp.ficha(jsonb_build_object('saude', jsonb_build_object('observacao', repeat('x', 501)))), 'BLOCO_INVALIDO'),
    ('lista com 21', pg_temp.ficha(jsonb_build_object('saude', jsonb_build_object('alergias',
        (SELECT jsonb_agg('a'::text) FROM generate_series(1, 21))))), 'BLOCO_INVALIDO'),
    ('item de lista vazio', pg_temp.ficha('{"saude":{"alergias":[""]}}'), 'BLOCO_INVALIDO'),
    ('escolha fora', pg_temp.ficha('{"saude":{},"pele":{"fototipo":"VII"}}'), 'BLOCO_INVALIDO'),
    ('bloco não objeto', pg_temp.ficha('{"saude":[]}'), 'BLOCO_INVALIDO'),
    ('versão desconhecida', '{"versao_formulario":2,"blocos":{"saude":{}}}'::jsonb, 'VERSAO_DESCONHECIDA'),
    ('chave solta na raiz', '{"versao_formulario":1,"blocos":{"saude":{}},"x":1}'::jsonb, 'FICHA_INVALIDA'),
    ('não é objeto', '[]'::jsonb, 'FICHA_INVALIDA')
    ) AS t(nome, ficha, esperado)
  LOOP
    PERFORM pg_temp.como(pg_temp.id('dona'));
    r := public.brizu_ficha_gravar(pg_temp.id('cli'), caso.ficha);
    RESET ROLE;
    PERFORM pg_temp.confere(r ->> 'code' = caso.esperado, caso.nome || ': esperado ' || caso.esperado || ', veio ' || r::text);
  END LOOP;
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_gravar(pg_temp.id('cli'), NULL);
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'FICHA_INVALIDA', 'nulo: ' || r::text);
  -- a ficha válida e completa do ramo passa (saúde, pele e corpo)
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_gravar(pg_temp.id('cli'), pg_temp.ficha('{"saude":{"marca_passo":true,"anticoagulante":true},"pele":{"fototipo":"III","pele_sensivel":false},"corpo":{"areas_de_dor":"lombar"}}'));
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND r -> 'alertas' = '["anticoagulante","marca_passo"]'::jsonb, 'ficha completa: ' || r::text);
  RESET SESSION AUTHORIZATION;
  SELECT count(*) INTO depois FROM public.aesthetic_anamnesis WHERE client_id = pg_temp.id('cli');
  SET LOCAL SESSION AUTHORIZATION authenticator;
  -- as recusas não gravam nada; só a ficha válida entra
  PERFORM pg_temp.confere(depois = antes + 1, 'só a ficha válida deveria entrar: antes ' || antes || ', depois ' || depois);
END $$;

-- ---- 8b. ficha de antes do formulário (sem "blocos"): conta como alerta, conteúdo cru para a gestão
DO $$
DECLARE r jsonb;
BEGIN
  RESET SESSION AUTHORIZATION;
  INSERT INTO public.aesthetic_anamnesis (shop_id, client_id, answers)
  VALUES (pg_temp.id('loja'), pg_temp.id('cli_arq'), '{"antigo":"alergia a látex"}'::jsonb);
  SET LOCAL SESSION AUTHORIZATION authenticator;
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  r := public.brizu_ficha_ler(pg_temp.id('cli_arq'));
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'tem_alerta')::boolean, 'ficha antiga com conteúdo deve valer como alerta para a recepção: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_ler(pg_temp.id('cli_arq'));
  RESET ROLE;
  PERFORM pg_temp.confere((r #>> '{ficha,legado}')::boolean AND r #>> '{ficha,respostas,antigo}' = 'alergia a látex'
    AND r #> '{ficha,alertas}' = '[]'::jsonb, 'ficha antiga deve vir marcada como legada, com o conteúdo cru: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_sinais(ARRAY[pg_temp.id('cli_arq')]);
  RESET ROLE;
  PERFORM pg_temp.confere(r -> 'com_alerta' = jsonb_build_array(pg_temp.id('cli_arq')), 'ficha antiga entra nos sinais: ' || r::text);
END $$;

-- profissional desativado perde o acesso mesmo ainda sendo membro; item de lista só de espaços é recusado
DO $$
DECLARE r jsonb;
BEGIN
  RESET SESSION AUTHORIZATION;
  UPDATE public.professionals SET active = false WHERE user_id = pg_temp.id('prof_6d');
  SET LOCAL SESSION AUTHORIZATION authenticator;
  PERFORM pg_temp.como(pg_temp.id('prof_6d'));
  r := public.brizu_ficha_ler(pg_temp.id('cli'));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'NAO_ENCONTRADO', 'profissional desativado não lê: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_gravar(pg_temp.id('cli'), pg_temp.ficha('{"saude":{"alergias":["   "]}}'));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'BLOCO_INVALIDO', 'item de alergia só de espaços deve ser recusado: ' || r::text);
END $$;

-- ---- 8c. versões paginadas: 50 por vez, com o sinal de que há mais e o cursor (nada some calado)
DO $$
DECLARE r jsonb; r2 jsonb; v_c50 uuid; v_c51 uuid; v_ids text[];
BEGIN
  RESET SESSION AUTHORIZATION;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'Cliente 50', '11900000511') RETURNING id INTO v_c50;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'Cliente 51', '11900000512') RETURNING id INTO v_c51;
  INSERT INTO public.aesthetic_anamnesis (shop_id, client_id, answers, performed_at)
  SELECT pg_temp.id('loja'), v_c50, jsonb_build_object('versao_formulario', 1, 'blocos', jsonb_build_object('saude', '{}'::jsonb)),
         now() - make_interval(mins => g) FROM generate_series(1, 50) g;
  INSERT INTO public.aesthetic_anamnesis (shop_id, client_id, answers, performed_at)
  SELECT pg_temp.id('loja'), v_c51, jsonb_build_object('versao_formulario', 1, 'blocos', jsonb_build_object('saude', '{}'::jsonb)),
         now() - make_interval(mins => g) FROM generate_series(1, 51) g;
  SET LOCAL SESSION AUTHORIZATION authenticator;
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_ler(v_c50);
  RESET ROLE;
  PERFORM pg_temp.confere(jsonb_array_length(r -> 'versoes') = 50 AND (r ->> 'versoes_tem_mais')::boolean IS FALSE
    AND r -> 'versoes_proximo' = 'null'::jsonb, 'com exatamente 50 versões não há mais: ' || (r -> 'versoes_tem_mais')::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_ler(v_c51);
  RESET ROLE;
  PERFORM pg_temp.confere(jsonb_array_length(r -> 'versoes') = 50 AND (r ->> 'versoes_tem_mais')::boolean AND r ->> 'versoes_proximo' IS NOT NULL,
    'com 51 versões a primeira página traz 50 e diz que há mais: ' || (r -> 'versoes_tem_mais')::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r2 := public.brizu_ficha_ler(v_c51, NULL, (r ->> 'versoes_proximo')::uuid);
  RESET ROLE;
  PERFORM pg_temp.confere(jsonb_array_length(r2 -> 'versoes') = 1 AND (r2 ->> 'versoes_tem_mais')::boolean IS FALSE,
    'a segunda página traz a versão que faltava: ' || r2::text);
  SELECT array_agg(x ->> 'id') INTO v_ids FROM jsonb_array_elements((r -> 'versoes') || (r2 -> 'versoes')) x;
  PERFORM pg_temp.confere(cardinality(v_ids) = 51 AND (SELECT count(DISTINCT i) FROM unnest(v_ids) i) = 51, 'as duas páginas somam 51 sem repetir');
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_ler(v_c50, NULL, (r2 #>> '{versoes,0,id}')::uuid);
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'CURSOR_INVALIDO', 'cursor de outro cliente é recusado: ' || r::text);
END $$;

-- ---- 9. cliente arquivado lê, não grava; anonimizado nem lê; loja em modo leitura lê, não grava
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_gravar(pg_temp.id('cli_arq'), pg_temp.ficha('{"saude":{}}'));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'CLIENTE_ARQUIVADO', 'arquivada: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_ler(pg_temp.id('cli_arq'));
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'pode_gravar')::boolean IS FALSE, 'arquivada lê, sem poder gravar: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_ler(pg_temp.id('cli_anon'));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'CLIENTE_ANONIMIZADO', 'anonimizada não lê: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_ficha_gravar(pg_temp.id('cli_anon'), pg_temp.ficha('{"saude":{}}'));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'CLIENTE_ANONIMIZADO', 'anonimizada não grava: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona_r'));
  r := public.brizu_ficha_gravar(pg_temp.id('cli_r'), pg_temp.ficha('{"saude":{}}'));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'LOJA_SOMENTE_LEITURA', 'loja em modo leitura não grava: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona_r'));
  r := public.brizu_ficha_ler(pg_temp.id('cli_r'));
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'pode_gravar')::boolean IS FALSE, 'modo leitura lê, sem poder gravar: ' || r::text);
END $$;

RESET SESSION AUTHORIZATION;
-- ---- 10. registro de acesso: quem, em que papel, e nada some por UPDATE/DELETE de quem opera
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM public.ficha_acessos WHERE client_id = pg_temp.id('cli') AND acao = 'gravar';
  PERFORM pg_temp.confere(n >= 7, 'as gravações deixam registro (esperado 7 ou mais), veio ' || n);
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.ficha_acessos WHERE user_id = pg_temp.id('dona') AND papel = 'gestao' AND acao = 'ler'),
    'a leitura da dona deixa registro com papel gestao');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.ficha_acessos WHERE user_id = pg_temp.id('prof_6d') AND papel = 'profissional'),
    'a leitura do profissional deixa registro com papel profissional');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.ficha_acessos WHERE user_id IN
    (pg_temp.id('super'), pg_temp.id('conta_cli'), pg_temp.id('dona_b'), pg_temp.id('solto'), pg_temp.id('prof_sem'))),
    'quem foi barrado não deixa registro de acesso');
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;

RESET SESSION AUTHORIZATION;
-- authenticated e anon não tocam nas duas tabelas novas, nem na ficha (a porta é só as RPCs)
DO $$
DECLARE t text; p text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.ficha_acessos', 'public.ficha_config_loja', 'public.aesthetic_anamnesis'] LOOP
    FOREACH p IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
      PERFORM pg_temp.confere(NOT has_table_privilege('authenticated', t, p) AND NOT has_table_privilege('anon', t, p),
        t || ' não deve dar ' || p || ' a authenticated nem a anon');
    END LOOP;
  END LOOP;
END $$;

RESET SESSION AUTHORIZATION;

-- ---- 11. a ficha é imutável e a linha é da loja do cliente
DO $$
DECLARE v_id uuid; v_rej boolean := false;
BEGIN
  SELECT id INTO v_id FROM public.aesthetic_anamnesis WHERE client_id = pg_temp.id('cli') LIMIT 1;
  BEGIN
    UPDATE public.aesthetic_anamnesis SET answers = '{}'::jsonb WHERE id = v_id;
  EXCEPTION WHEN OTHERS THEN v_rej := true;
  END;
  PERFORM pg_temp.confere(v_rej, 'UPDATE na ficha deveria ser recusado');
  v_rej := false;
  BEGIN
    DELETE FROM public.aesthetic_anamnesis WHERE id = v_id;
  EXCEPTION WHEN OTHERS THEN v_rej := true;
  END;
  PERFORM pg_temp.confere(v_rej, 'DELETE na ficha deveria ser recusado');
  v_rej := false;
  BEGIN
    INSERT INTO public.aesthetic_anamnesis (shop_id, client_id, answers)
    VALUES (pg_temp.id('loja'), pg_temp.id('cli_b'), '{}'::jsonb);
  EXCEPTION WHEN foreign_key_violation THEN v_rej := true;
  END;
  PERFORM pg_temp.confere(v_rej, 'ficha com loja de um e cliente de outro deveria ser recusada (23503)');
  -- as colunas novas têm as regras
  v_rej := false;
  BEGIN
    INSERT INTO public.aesthetic_anamnesis (shop_id, client_id, answers, origem)
    VALUES (pg_temp.id('loja'), pg_temp.id('cli'), '{}'::jsonb, 'qualquer');
  EXCEPTION WHEN check_violation THEN v_rej := true;
  END;
  PERFORM pg_temp.confere(v_rej, 'origem fora de equipe/cliente deveria ser recusada');
END $$;

-- ---- 12. o registro de acesso fica depois da anonimização (decisão LGPD "manter"): é a prova do acesso
DO $$
BEGIN
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM private.lgpd_decisao_por_tabela()
    WHERE tabela = 'public.ficha_acessos' AND coluna = 'client_id' AND decisao = 'manter'),
    'ficha_acessos deveria estar na decisão LGPD como manter');
END $$;

-- ---- 13. dado de saúde não sai do caminho da ficha: só estas rotinas tocam as tabelas; nenhuma visão,
--          publicação (tempo real) nem gatilho de aviso. Rotina nova que precise ler entra aqui, com revisão
--          de para onde o dado vai (log, push, e-mail e assistente não podem).
DO $$
DECLARE
  re constant text := '(aesthetic_anamnesis|procedure_records|recommended_returns|ficha_acessos|before_after_photos)';
  v_achado text;
BEGIN
  SELECT string_agg(n.nspname || '.' || p.proname, ', ' ORDER BY 1) INTO v_achado
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_temp'
     AND p.prosrc ~ re
     AND n.nspname || '.' || p.proname <> ALL (ARRAY[
       -- lista o que fica fechado ao suporte, só pelo nome da tabela (20261124003453)
       'private.brizu_suporte_portas',
       'private.lgpd_aplicar_descarte', 'private.lgpd_decisao_por_tabela', 'private.lgpd_descarte_pode_apagar',
       'private.lgpd_tabelas_do_descarte', 'public.brizu_ficha_gravar', 'public.brizu_ficha_ler',
       'public.brizu_ficha_sinais', 'public.brizu_registro_gravar', 'public.brizu_registro_ler',
       'public.dz23_beauty_record_procedure', 'public.exportar_dados_do_titular', 'public.lgpd_anonimizar_ficha',
       -- 3411: passar o horário para a ficha certa leva junto o que é dele; não lê nem devolve o conteúdo
       'private.brizu_horario_nao_move', 'public.brizu_mover_horario_para_a_ficha',
       -- 3484: só a data de retorno e a situação do convite, nunca o motivo; a mensagem e o endereço não dizem o serviço
       'private.brizu_divulgacao_recente', 'private.brizu_retorno_barrar', 'private.brizu_retorno_ao_concluir',
       'private.brizu_retorno_ao_mudar_prazo', 'private.brizu_retorno_impedimento', 'public.brizu_retorno_do_atendimento',
       'public.brizu_ajustar_retorno', 'public.brizu_retorno_automatico', 'public.brizu_retornos_a_enviar',
       'public.brizu_registrar_envio_do_retorno', 'public.brizu_abrir_retorno']);
  PERFORM pg_temp.confere(v_achado IS NULL, 'rotina não declarada toca dado de saúde: ' || v_achado);
  -- as do retorno não tocam o motivo, que é texto livre da ficha
  SELECT string_agg(p.proname, ', ') INTO v_achado
    FROM pg_proc p WHERE p.proname ~ '^brizu_.*(retorno|divulgacao_recente)' AND p.prosrc ~ '\y(r|x|rr)\.reason\y';
  PERFORM pg_temp.confere(v_achado IS NULL, 'rotina do retorno lê o motivo: ' || v_achado);
  SELECT string_agg(schemaname || '.' || viewname, ', ') INTO v_achado
    FROM (SELECT schemaname, viewname, definition FROM pg_views
          UNION ALL SELECT schemaname, matviewname, definition FROM pg_matviews) v
   WHERE definition ~ re;
  PERFORM pg_temp.confere(v_achado IS NULL, 'visão sobre dado de saúde: ' || v_achado);
  SELECT string_agg(pubname || ':' || tablename, ', ') INTO v_achado FROM pg_publication_tables WHERE tablename ~ re;
  PERFORM pg_temp.confere(v_achado IS NULL, 'dado de saúde publicado no tempo real: ' || v_achado);
  SELECT string_agg(c.relname || ':' || t.tgname, ', ') INTO v_achado
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_proc p ON p.oid = t.tgfoid
   WHERE NOT t.tgisinternal AND c.relname ~ re
     AND p.proname NOT IN ('guard_immutable', 'brizu_ficha_mesma_loja');
  PERFORM pg_temp.confere(v_achado IS NULL, 'gatilho não declarado em tabela de saúde: ' || v_achado);
  -- a rotina antiga de gravação não valida papel por atendimento: só o servidor pode chamar
  PERFORM pg_temp.confere(NOT EXISTS (
    SELECT 1 FROM pg_proc p, unnest(ARRAY['authenticated', 'anon']) AS r(papel)
     WHERE p.proname IN ('dz23_beauty_record_procedure', 'exportar_dados_do_titular', 'lgpd_anonimizar_ficha')
       AND has_function_privilege(r.papel, p.oid, 'EXECUTE')),
    'porta antiga de dado de saúde aberta ao navegador');
END $$;

ROLLBACK;
