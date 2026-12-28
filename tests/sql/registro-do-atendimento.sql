-- Registro do atendimento (migração 20261124003176, banco B), por papel, pela API de verdade.
--   brizu_registro_gravar: dona, administradora e o profissional DO atendimento gravam; gerente só lê; recepção não
--     vê nem grava; profissional de outro atendimento não grava (lê, se tem atendimento com o cliente); super_admin,
--     conta de cliente, outra loja e anon não. Um registro ORIGINAL por atendimento; correção = linha nova com
--     corrige_id e motivo; a original fica; a tabela é imutável; só atendimento confirmado/concluído e até 1 dia
--     à frente; retorno recomendado opcional (o novo ignora o antigo); produtos com lote e validade validados.
--   brizu_registro_ler: lista com a cadeia de correções e os retornos; cada leitura e gravação deixa registro.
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
CREATE FUNCTION pg_temp.acessos(_user uuid, _acao text) RETURNS int LANGUAGE sql SECURITY DEFINER AS $f$
  SELECT count(*)::int FROM public.ficha_acessos WHERE user_id = _user AND (_acao IS NULL OR acao = _acao)
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.anonimo(), pg_temp.confere(boolean, text),
  pg_temp.id(text), pg_temp.acessos(uuid, text) TO PUBLIC;


DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_admin uuid := gen_random_uuid(); v_gerente uuid := gen_random_uuid();
  v_recep uuid := gen_random_uuid(); v_prof uuid := gen_random_uuid(); v_outro uuid := gen_random_uuid();
  v_sem uuid := gen_random_uuid(); v_super uuid := gen_random_uuid(); v_conta uuid := gen_random_uuid();
  v_dona_b uuid := gen_random_uuid(); v_solto uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_serv uuid; v_cli uuid; v_cli_b uuid;
  v_p uuid; v_po uuid; v_ps uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT x, 'prova-reg-' || x || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_admin, v_gerente, v_recep, v_prof, v_outro, v_sem, v_super, v_conta, v_dona_b, v_solto]) AS x;
  INSERT INTO public.profiles (id, full_name) VALUES (v_prof, 'Profissional Prova'), (v_dona, 'Dona Prova')
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.user_roles (user_id, role) VALUES (v_super, 'super_admin');
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, ramos)
  VALUES (v_dona, 'Prova reg A', 'prova-reg-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days', ARRAY['estetica'])
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, ramos)
  VALUES (v_dona_b, 'Prova reg B', 'prova-reg-b-' || replace(v_dona_b::text, '-', ''), now() + interval '10 days', ARRAY['salao'])
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'), (v_loja, v_recep, 'reception'),
    (v_loja, v_prof, 'professional'), (v_loja, v_outro, 'professional'), (v_loja, v_sem, 'professional'),
    (v_loja_b, v_dona_b, 'owner');
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Prof', v_prof, true) RETURNING id INTO v_p;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Outro', v_outro, true) RETURNING id INTO v_po;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Sem', v_sem, true) RETURNING id INTO v_ps;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Limpeza', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente A', '11900000601', v_conta) RETURNING id INTO v_cli;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_b, 'Cliente B', '11900000602') RETURNING id INTO v_cli_b;
  INSERT INTO ids VALUES ('dona', v_dona), ('admin', v_admin), ('gerente', v_gerente), ('recepcao', v_recep), ('prof', v_prof),
    ('outro', v_outro), ('sem', v_sem), ('super', v_super), ('conta', v_conta), ('dona_b', v_dona_b), ('solto', v_solto),
    ('loja', v_loja), ('loja_b', v_loja_b), ('cli', v_cli), ('cli_b', v_cli_b), ('servico', v_serv), ('p_prof', v_p);
  -- a1: confirmado, do profissional "prof"; a2: concluído ontem, do "prof", mesmo serviço; a3: cancelado;
  -- a4: daqui a 3 dias; a5: pendente; a6: confirmado, do "outro"; a7: confirmado, do "prof" (para a correção)
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT v_loja, pid, v_serv, v_cli, now() + off, now() + off + interval '1 hour', st::public.appointment_status, 80
    FROM (VALUES ('a1', v_p, interval '-3 hours', 'confirmed'), ('a2', v_p, interval '-1 day', 'completed'),
                 ('a3', v_p, interval '-5 hours', 'canceled'), ('a4', v_p, interval '3 days', 'confirmed'),
                 ('a5', v_p, interval '-4 hours', 'pending'), ('a6', v_po, interval '-6 hours', 'confirmed'),
                 ('a7', v_p, interval '-2 days', 'completed'), ('a8', v_p, interval '-2 hours', 'confirmed')) AS t (k, pid, off, st);
  INSERT INTO ids SELECT 'ap_' || x.k, a.id FROM public.appointments a
    JOIN (VALUES ('a1', interval '-3 hours'), ('a2', interval '-1 day'), ('a3', interval '-5 hours'), ('a4', interval '3 days'),
                 ('a5', interval '-4 hours'), ('a6', interval '-6 hours'), ('a7', interval '-2 days'),
                 ('a8', interval '-2 hours')) AS x (k, off)
      ON abs(extract(epoch FROM (a.starts_at - (now() + x.off)))) < 5 AND a.client_id = v_cli;
  SET LOCAL session_replication_role = origin;
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;

-- 1. anon não executa
DO $$
DECLARE n int := 0;
BEGIN
  PERFORM pg_temp.anonimo();
  BEGIN PERFORM public.brizu_registro_gravar(pg_temp.id('ap_a1'), 'Limpeza de pele completa'); n := n + 1;
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.brizu_registro_ler(pg_temp.id('cli')); n := n + 1;
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  RESET ROLE;
  PERFORM pg_temp.confere(n = 0, 'anon executou ' || n || ' RPCs do registro');
END $$;

-- 2. quem grava e quem não grava (atendimento a1, do profissional "prof")
DO $$
DECLARE r jsonb;
BEGIN
  -- a recusa vem ANTES de qualquer gravação: gerente, recepção, outro profissional e quem não tem papel
  PERFORM pg_temp.como(pg_temp.id('gerente'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a1'), 'Limpeza de pele completa');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'SEM_PERMISSAO', 'gerente só lê: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a1'), 'Limpeza de pele completa');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'SEM_PERMISSAO' OR r ->> 'code' = 'NAO_ENCONTRADO', 'recepção não grava: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('outro'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a1'), 'Limpeza de pele completa');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' IN ('SEM_PERMISSAO', 'NAO_ENCONTRADO'), 'profissional de outro atendimento não grava: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('sem'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a1'), 'Limpeza de pele completa');
  RESET ROLE;
  PERFORM pg_temp.confere(r = '{"ok": false, "code": "NAO_ENCONTRADO"}'::jsonb, 'profissional sem atendimento: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('super'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a1'), 'Limpeza de pele completa');
  RESET ROLE;
  PERFORM pg_temp.confere(r = '{"ok": false, "code": "NAO_ENCONTRADO"}'::jsonb, 'super_admin: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('conta'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a1'), 'Limpeza de pele completa');
  RESET ROLE;
  PERFORM pg_temp.confere(r = '{"ok": false, "code": "NAO_ENCONTRADO"}'::jsonb, 'conta do cliente: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona_b'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a1'), 'Limpeza de pele completa');
  RESET ROLE;
  PERFORM pg_temp.confere(r = '{"ok": false, "code": "NAO_ENCONTRADO"}'::jsonb, 'outra loja: ' || r::text);
  -- quem pode: o profissional do atendimento grava o a1; a administradora grava o a2; a dona o a7
  PERFORM pg_temp.como(pg_temp.id('prof'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a1'), 'Limpeza de pele completa',
    '[{"nome":"Ácido mandélico","lote":"L123","validade":"2027-05"},{"nome":"Máscara calmante"}]'::jsonb,
    'rosto', 'pH 3,5, 4 minutos', 'pele sensível na testa', current_date + 21, 'voltar em 21 dias');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'sessao')::int = 1, 'profissional do atendimento grava: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('admin'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a2'), 'Limpeza de pele e extração');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'sessao')::int = 2, 'administradora grava, e é a sessão 2 do cliente neste serviço: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a7'), 'Peeling superficial');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'dona grava: ' || r::text);
END $$;

-- 3. um original por atendimento; correção com motivo; sessão conta por cliente e serviço
DO $$
DECLARE r jsonb; v_orig uuid; v_outro uuid;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('prof'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a1'), 'Outra anotação');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'JA_REGISTRADO', 'segundo original do mesmo atendimento: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_registro_ler(pg_temp.id('cli'), pg_temp.id('ap_a1'));
  RESET ROLE;
  v_orig := (r -> 'registros' -> 0 ->> 'id')::uuid;
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_registro_ler(pg_temp.id('cli'), pg_temp.id('ap_a2'));
  RESET ROLE;
  v_outro := (r -> 'registros' -> 0 ->> 'id')::uuid;
  PERFORM pg_temp.como(pg_temp.id('prof'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a1'), 'Limpeza completa com lote corrigido', '[{"nome":"Ácido mandélico","lote":"L124"}]'::jsonb,
    NULL, NULL, NULL, NULL, NULL, v_orig, NULL);
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'MOTIVO_OBRIGATORIO', 'correção sem motivo: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('prof'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a1'), 'Limpeza completa com lote corrigido', '[{"nome":"Ácido mandélico","lote":"L124"}]'::jsonb,
    NULL, NULL, NULL, NULL, NULL, v_outro, 'lote errado');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'CORRECAO_INVALIDA', 'correção de registro de outro atendimento: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('prof'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a1'), 'Limpeza completa com lote corrigido', '[{"nome":"Ácido mandélico","lote":"L124"}]'::jsonb,
    NULL, NULL, NULL, current_date + 30, 'novo prazo', v_orig, 'lote digitado errado');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'correção com motivo: ' || r::text);
  -- corrigir uma versão que já foi corrigida bifurcaria a cadeia: só a vigente se corrige
  PERFORM pg_temp.como(pg_temp.id('prof'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a1'), 'Outra correção da original', '[]'::jsonb,
    NULL, NULL, NULL, NULL, NULL, v_orig, 'segunda correção da mesma versão');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'CORRECAO_DESATUALIZADA', 'só a versão vigente se corrige: ' || r::text);
  -- a lista traz a original E a correção, a mais nova primeiro; o retorno antigo ficou ignorado
  PERFORM pg_temp.como(pg_temp.id('gerente'));
  r := public.brizu_registro_ler(pg_temp.id('cli'), pg_temp.id('ap_a1'));
  RESET ROLE;
  PERFORM pg_temp.confere(jsonb_array_length(r -> 'registros') = 2
    AND r #>> '{registros,0,corrige_id}' = v_orig::text AND r #>> '{registros,0,motivo_correcao}' = 'lote digitado errado'
    AND r #>> '{registros,1,feito}' = 'Limpeza de pele completa' AND r #>> '{registros,1,produtos,0,lote}' = 'L123',
    'a cadeia da correção deve trazer as duas versões: ' || r::text);
  PERFORM pg_temp.confere((SELECT count(*) FROM jsonb_array_elements(r -> 'retornos') e WHERE e ->> 'situacao' = 'ignored') = 1
    AND (SELECT count(*) FROM jsonb_array_elements(r -> 'retornos') e WHERE e ->> 'situacao' = 'recommended') = 1,
    'o retorno novo vale e o antigo fica ignorado: ' || (r -> 'retornos')::text);
  PERFORM pg_temp.confere((r #>> '{registros,1,registrado_por}') = 'Profissional Prova', 'nome de quem registrou: ' || r::text);
  -- sessão: a2 (ontem) veio depois do a1 na ordem de gravação e é do mesmo serviço: sessão 2
END $$;

-- 4. quem lê: gestão e profissional com atendimento; recepção e quem não é da conta, não
DO $$
DECLARE r jsonb; papel text;
BEGIN
  FOREACH papel IN ARRAY ARRAY['dona', 'admin', 'gerente', 'prof', 'outro'] LOOP
    PERFORM pg_temp.como(pg_temp.id(papel));
    r := public.brizu_registro_ler(pg_temp.id('cli'));
    RESET ROLE;
    PERFORM pg_temp.confere((r ->> 'ok')::boolean AND jsonb_array_length(r -> 'registros') >= 3, papel || ' deveria ler: ' || r::text);
  END LOOP;
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  r := public.brizu_registro_ler(pg_temp.id('cli'));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'SEM_PERMISSAO' AND r::text NOT ILIKE '%Limpeza%', 'recepção não lê o registro: ' || r::text);
  FOREACH papel IN ARRAY ARRAY['sem', 'super', 'conta', 'dona_b', 'solto'] LOOP
    PERFORM pg_temp.como(pg_temp.id(papel));
    r := public.brizu_registro_ler(pg_temp.id('cli'));
    RESET ROLE;
    PERFORM pg_temp.confere(r = '{"ok": false, "code": "NAO_ENCONTRADO"}'::jsonb, papel || ' não deveria ler: ' || r::text);
  END LOOP;
END $$;

-- 5. regras do atendimento e validação (nada é gravado pela metade)
DO $$
DECLARE r jsonb; caso record;
BEGIN
  FOR caso IN SELECT * FROM (VALUES
    ('cancelado', 'ap_a3', 'Limpeza de pele', '[]'::jsonb, NULL::date, 'ATENDIMENTO_NAO_REGISTRAVEL'),
    ('pendente', 'ap_a5', 'Limpeza de pele', '[]'::jsonb, NULL, 'ATENDIMENTO_NAO_REGISTRAVEL'),
    ('no futuro', 'ap_a4', 'Limpeza de pele', '[]'::jsonb, NULL, 'ATENDIMENTO_NO_FUTURO'),
    ('feito curto', 'ap_a6', 'ok', '[]'::jsonb, NULL, 'REGISTRO_FEITO_INVALIDO'),
    ('produtos não é lista', 'ap_a6', 'Limpeza de pele', '{"nome":"x"}'::jsonb, NULL, 'PRODUTOS_INVALIDOS'),
    ('produto sem nome', 'ap_a6', 'Limpeza de pele', '[{"lote":"1"}]'::jsonb, NULL, 'PRODUTOS_INVALIDOS'),
    ('produto com campo solto', 'ap_a6', 'Limpeza de pele', '[{"nome":"x","preco":3}]'::jsonb, NULL, 'PRODUTOS_INVALIDOS'),
    -- "ontem" no dia do estabelecimento: das 21h à meia-noite de Brasília, o current_date (UTC) já é amanhã
    ('retorno no passado', 'ap_a6', 'Limpeza de pele', '[]'::jsonb,
     (now() AT TIME ZONE 'America/Sao_Paulo')::date - 1, 'RETORNO_INVALIDO'),
    ('retorno distante', 'ap_a6', 'Limpeza de pele', '[]'::jsonb, current_date + 900, 'RETORNO_INVALIDO')
  ) AS t (nome, ap, feito, produtos, retorno, esperado)
  LOOP
    PERFORM pg_temp.como(pg_temp.id('dona'));
    r := public.brizu_registro_gravar(pg_temp.id(caso.ap), caso.feito, caso.produtos, NULL, NULL, NULL, caso.retorno);
    RESET ROLE;
    PERFORM pg_temp.confere(r ->> 'code' = caso.esperado, caso.nome || ': esperado ' || caso.esperado || ', veio ' || r::text);
  END LOOP;
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a6'), 'Limpeza de pele', jsonb_build_array(jsonb_build_object('nome', repeat('n', 81))));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'PRODUTOS_INVALIDOS', 'nome de produto grande demais: ' || r::text);
  -- a6 continua sem registro (todas as recusas acima); o válido entra
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_registro_ler(pg_temp.id('cli'), pg_temp.id('ap_a6'));
  RESET ROLE;
  PERFORM pg_temp.confere(jsonb_array_length(r -> 'registros') = 0, 'recusas não gravam nada: ' || r::text);
END $$;

-- 5b. "hoje" é o dia do estabelecimento (shops.timezone), não o dia em UTC: às 21h30 de Brasília já é outro dia em UTC
DO $$
DECLARE r jsonb; v_hoje date;
BEGIN
  RESET SESSION AUTHORIZATION;
  PERFORM pg_temp.confere(private.brizu_dia_da_loja(pg_temp.id('loja'), '2026-12-25 00:30:00+00') = DATE '2026-12-24',
    '00:30 UTC de 25/12 ainda é 24/12 em São Paulo');
  PERFORM pg_temp.confere(private.brizu_dia_da_loja(pg_temp.id('loja'), '2026-12-25 03:00:00+00') = DATE '2026-12-25',
    '03:00 UTC de 25/12 já é 25/12 em São Paulo');
  v_hoje := private.brizu_dia_da_loja(pg_temp.id('loja'), now());
  SET LOCAL SESSION AUTHORIZATION authenticator;
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a8'), 'Limpeza de pele', '[]'::jsonb, NULL, NULL, NULL, v_hoje - 1);
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'RETORNO_INVALIDO', 'ontem (no dia da loja) é recusado: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a8'), 'Limpeza de pele', '[]'::jsonb, NULL, NULL, NULL, v_hoje + 731);
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'RETORNO_INVALIDO', 'depois de 2 anos é recusado: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_a8'), 'Limpeza de pele', '[]'::jsonb, NULL, NULL, NULL, v_hoje);
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'o dia de hoje da loja é aceito: ' || r::text);
END $$;

-- 5c. leitura paginada: 100 registros por vez, com o sinal de que há mais e o cursor (nada some calado)
DO $$
DECLARE r jsonb; r2 jsonb; v_c100 uuid; v_c101 uuid; v_ids text[]; n int;
BEGIN
  RESET SESSION AUTHORIZATION;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'Cliente 100', '11900000611') RETURNING id INTO v_c100;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'Cliente 101', '11900000612') RETURNING id INTO v_c101;
  INSERT INTO public.procedure_records (shop_id, client_id, metadata, created_at)
  SELECT pg_temp.id('loja'), v_c100, jsonb_build_object('feito', 'sessão ' || g), now() - make_interval(mins => g) FROM generate_series(1, 100) g;
  INSERT INTO public.procedure_records (shop_id, client_id, metadata, created_at)
  SELECT pg_temp.id('loja'), v_c101, jsonb_build_object('feito', 'sessão ' || g), now() - make_interval(mins => g) FROM generate_series(1, 101) g;
  INSERT INTO ids VALUES ('c100', v_c100), ('c101', v_c101);
  SET LOCAL SESSION AUTHORIZATION authenticator;
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_registro_ler(v_c100);
  RESET ROLE;
  PERFORM pg_temp.confere(jsonb_array_length(r -> 'registros') = 100 AND (r ->> 'tem_mais')::boolean IS FALSE AND r -> 'proximo' = 'null'::jsonb,
    'com exatamente 100 registros não há mais: ' || (r -> 'tem_mais')::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_registro_ler(v_c101);
  RESET ROLE;
  PERFORM pg_temp.confere(jsonb_array_length(r -> 'registros') = 100 AND (r ->> 'tem_mais')::boolean AND r ->> 'proximo' IS NOT NULL,
    'com 101 registros a primeira página traz 100 e diz que há mais: ' || (r -> 'tem_mais')::text);
  PERFORM pg_temp.confere(r #>> '{registros,0,feito}' = 'sessão 1' AND r #>> '{registros,99,feito}' = 'sessão 100', 'ordem: do mais novo ao mais antigo');
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r2 := public.brizu_registro_ler(v_c101, NULL, (r ->> 'proximo')::uuid);
  RESET ROLE;
  PERFORM pg_temp.confere(jsonb_array_length(r2 -> 'registros') = 1 AND r2 #>> '{registros,0,feito}' = 'sessão 101'
    AND (r2 ->> 'tem_mais')::boolean IS FALSE, 'a segunda página traz o registro que faltava, sem mais: ' || r2::text);
  SELECT array_agg(x ->> 'id') INTO v_ids FROM jsonb_array_elements((r -> 'registros') || (r2 -> 'registros')) x;
  PERFORM pg_temp.confere(cardinality(v_ids) = 101 AND (SELECT count(DISTINCT i) FROM unnest(v_ids) i) = 101, 'as duas páginas somam 101 sem repetir');
  -- cursor de outro atendimento do mesmo cliente, quando a leitura é de um atendimento só
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_registro_ler(pg_temp.id('cli'), pg_temp.id('ap_a1'), (SELECT (public.brizu_registro_ler(pg_temp.id('cli'), pg_temp.id('ap_a2')) #>> '{registros,0,id}')::uuid));
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'CURSOR_INVALIDO', 'cursor de outro atendimento é recusado: ' || r::text);
  -- cursor de outro cliente
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_registro_ler(v_c100, NULL, (r2 #>> '{registros,0,id}')::uuid);
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'CURSOR_INVALIDO', 'cursor de outro cliente é recusado: ' || r::text);
END $$;

-- 6. registro de acesso e grants
RESET SESSION AUTHORIZATION;
DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.acessos(pg_temp.id('prof'), 'gravar_registro') = 2, 'o profissional gravou 2 vezes (original e correção)');
  PERFORM pg_temp.confere(pg_temp.acessos(pg_temp.id('dona'), 'gravar_registro') = 2 AND pg_temp.acessos(pg_temp.id('admin'), 'gravar_registro') = 1,
    'cada gravação deixa o registro de quem gravou');
  PERFORM pg_temp.confere(pg_temp.acessos(pg_temp.id('gerente'), 'ler_registro') >= 2, 'a leitura do gerente deixa registro');
  PERFORM pg_temp.confere(pg_temp.acessos(pg_temp.id('recepcao'), NULL) = 0 AND pg_temp.acessos(pg_temp.id('sem'), NULL) = 0
    AND pg_temp.acessos(pg_temp.id('super'), NULL) = 0, 'quem foi barrado não deixa registro');
  PERFORM pg_temp.confere(NOT has_table_privilege('authenticated', 'public.procedure_records', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.procedure_records', 'INSERT')
    AND NOT has_table_privilege('authenticated', 'public.recommended_returns', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.recommended_returns', 'INSERT')
    AND NOT has_table_privilege('anon', 'public.procedure_records', 'SELECT'),
    'as duas tabelas ficam sem grant para authenticated e anon');
END $$;

-- 7. imutável, e a linha é da loja do cliente
DO $$
DECLARE v_id uuid; v_rej boolean := false;
BEGIN
  SELECT id INTO v_id FROM public.procedure_records WHERE client_id = pg_temp.id('cli') LIMIT 1;
  BEGIN UPDATE public.procedure_records SET notes = 'adulterado' WHERE id = v_id;
  EXCEPTION WHEN OTHERS THEN v_rej := true; END;
  PERFORM pg_temp.confere(v_rej, 'UPDATE no registro deveria ser recusado');
  v_rej := false;
  BEGIN DELETE FROM public.procedure_records WHERE id = v_id;
  EXCEPTION WHEN OTHERS THEN v_rej := true; END;
  PERFORM pg_temp.confere(v_rej, 'DELETE no registro deveria ser recusado');
  v_rej := false;
  BEGIN INSERT INTO public.procedure_records (shop_id, client_id, metadata) VALUES (pg_temp.id('loja'), pg_temp.id('cli_b'), '{}'::jsonb);
  EXCEPTION WHEN foreign_key_violation THEN v_rej := true; END;
  PERFORM pg_temp.confere(v_rej, 'registro com loja de um e cliente de outro deveria ser recusado');
  v_rej := false;
  BEGIN INSERT INTO public.recommended_returns (shop_id, client_id, recommended_for) VALUES (pg_temp.id('loja'), pg_temp.id('cli_b'), current_date + 5);
  EXCEPTION WHEN foreign_key_violation THEN v_rej := true; END;
  PERFORM pg_temp.confere(v_rej, 'retorno com loja de um e cliente de outro deveria ser recusado');
  -- correção sem motivo é recusada pela própria tabela
  v_rej := false;
  BEGIN INSERT INTO public.procedure_records (shop_id, client_id, corrige_id, metadata) VALUES (pg_temp.id('loja'), pg_temp.id('cli'), v_id, '{}'::jsonb);
  EXCEPTION WHEN check_violation THEN v_rej := true; END;
  PERFORM pg_temp.confere(v_rej, 'correção sem motivo deveria ser recusada pela tabela');
END $$;

-- 7. horário marcado para OUTRA pessoa (003165): não grava registro na ficha de quem marcou, e não abre essa ficha
--    para o profissional que só atende a outra pessoa
RESET SESSION AUTHORIZATION;
DO $$
DECLARE v_cli uuid; v_ap uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'Cliente C', '11900000603')
  RETURNING id INTO v_cli;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT pg_temp.id('loja'), p.id, pg_temp.id('servico'), v_cli, now() - interval '8 hours', now() - interval '7 hours', 'confirmed', 80
    FROM public.professionals AS p WHERE p.shop_id = pg_temp.id('loja') AND p.user_id = pg_temp.id('sem')
  RETURNING id INTO v_ap;
  INSERT INTO ids VALUES ('cli_c', v_cli), ('ap_c', v_ap);
  SET LOCAL session_replication_role = origin;
END $$;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r jsonb;
BEGIN
  -- controle: com o horário sendo da própria cliente, o profissional lê
  PERFORM pg_temp.como(pg_temp.id('sem'));
  r := public.brizu_registro_ler(pg_temp.id('cli_c'));
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'controle: o profissional do horário lê: ' || r::text);
END $$;
RESET SESSION AUTHORIZATION;
UPDATE public.appointments SET atendido_nome = 'Pedro' WHERE id = pg_temp.id('ap_c');
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('sem'));
  r := public.brizu_registro_ler(pg_temp.id('cli_c'));
  RESET ROLE;
  PERFORM pg_temp.confere(r = '{"ok": false, "code": "NAO_ENCONTRADO"}'::jsonb, 'atendendo outra pessoa não lê a ficha de quem marcou: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('sem'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_c'), 'Limpeza de pele');
  RESET ROLE;
  PERFORM pg_temp.confere(r = '{"ok": false, "code": "NAO_ENCONTRADO"}'::jsonb, 'atendendo outra pessoa não grava: ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_registro_gravar(pg_temp.id('ap_c'), 'Limpeza de pele');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'REGISTRO_DE_OUTRA_PESSOA', 'nem a dona grava na ficha de quem marcou: ' || r::text);
END $$;
RESET SESSION AUTHORIZATION;
DO $$
BEGIN
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.procedure_records WHERE client_id = pg_temp.id('cli_c')),
    'nada foi gravado na ficha de quem marcou');
END $$;

ROLLBACK;
