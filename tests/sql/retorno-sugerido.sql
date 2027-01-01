-- Prova da 20261124003484: retorno sugerido e convite por WhatsApp.
--   N  a data nasce ao concluir, no dia do estabelecimento; mudar o prazo do serviço refaz só as datas automáticas;
--   A  ver e ajustar, papel a papel: dona, sócia, administração, gerência, recepção, profissional do atendimento, outro
--      profissional, cliente, estranho, ex-membro e dona de outro; recusa não muda nada;
--   R  o registro do atendimento troca a data automática, corrige a própria e, com o convite já enviado, avisa sem gravar nada;
--   L  ligar é de dona, sócia e administração; a gerência só vê;
--   I  cada motivo barra o convite, e dois serviços na mesma visita não contam como volta;
--   E  envio: horário no relógio do estabelecimento, um por retorno, nunca atrasado ao ligar, desligar para, interrompido não repete;
--   C  uma divulgação por pessoa em 7 dias, nos dois sentidos entre campanha e retorno;
--   U  o endereço leva um código que só abre no estabelecimento certo;
--   D  cópia do titular.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;

-- o relógio da prova usa fusos Etc/GMT, fora da lista do Brasil: ela sai só nesta transação, desfeita no ROLLBACK
ALTER TABLE public.shops DROP CONSTRAINT shops_fuso_chk;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;

-- Conexão nova: ninguém disse quem é. Tem de vir antes do primeiro set_config
DO $$
DECLARE v_sql text;
BEGIN
  PERFORM pg_temp.confere(current_setting('request.jwt.claims', true) IS NULL, 'a prova da conexão nova precisa vir primeiro');
  PERFORM pg_temp.confere(private.brizu_retorno_pode_mexer(gen_random_uuid(), gen_random_uuid(), NULL) IS FALSE
    AND private.brizu_retorno_pode_mexer(NULL, NULL, gen_random_uuid()) IS FALSE
    AND private.brizu_divulgacao_recente(NULL, NULL) IS FALSE, 'conexão nova: não respondeu falso');
  FOREACH v_sql IN ARRAY ARRAY[
    'SELECT public.brizu_retorno_do_atendimento(gen_random_uuid())',
    'SELECT public.brizu_ajustar_retorno(gen_random_uuid(), NULL)',
    'SELECT public.brizu_retorno_automatico(gen_random_uuid())',
    'SELECT public.brizu_ligar_retorno_automatico(gen_random_uuid(), true)'] LOOP
    BEGIN
      EXECUTE v_sql;
      RAISE EXCEPTION 'FALHOU: conexão nova: aceitou %', v_sql;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END $$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('owner'), ('admin'), ('manager'), ('reception'), ('professional'), ('outro_prof'), ('cliente'),
  ('estranho'), ('dona_de_outro'), ('ex_membro'), ('loja'), ('outra'), ('serv'), ('serv2'), ('prof'), ('prof2');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE SEQUENCE pg_temp.fone START 34840000;

-- Executa como a pessoa; erro volta como 'ERRO: <mensagem>'
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := 'ERRO: ' || SQLERRM;
  END;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.hoje() RETURNS date LANGUAGE sql AS $f$ SELECT private.brizu_dia_da_loja(pg_temp.id('loja'), now()) $f$;
-- relógio do estabelecimento em que agora são _hora horas
CREATE FUNCTION pg_temp.relogio(_hora int) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET timezone = (SELECT z.name FROM pg_timezone_names z WHERE z.name ~ '^Etc/GMT[+-][0-9]+$'
    AND extract(hour FROM now() AT TIME ZONE z.name) = _hora ORDER BY z.name LIMIT 1) WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
END $f$;
-- cliente nova, com conta, número confirmado e, se pedir, o aceite de divulgação
CREATE FUNCTION pg_temp.cliente(_nome text, _aceita boolean DEFAULT true) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid(); v_fone text := '119' || nextval('pg_temp.fone');
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, phone, phone_confirmed_at) VALUES (v, '3484-' || v || '@teste.invalid', '55' || v_fone, now());
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor) VALUES (v, 'phone', private.brizu_cadastro_fone_da_conta('55' || v_fone));
  INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id) VALUES (v, pg_temp.id('loja'), _nome, v_fone, v);
  IF _aceita THEN
    INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at, created_at, origem, actor_user_id)
    SELECT pg_temp.id('loja'), v, 'marketing', 'termo', t.versao, 'accepted', now() - interval '3 days', now() - interval '3 days', 'app', v
      FROM private.brizu_texto_do_aceite_de_marketing() t;
  END IF;
  SET LOCAL session_replication_role = origin;
  RETURN v;
END $f$;
-- atendimento que foi há _dias dias, concluído agora
-- meio-dia no relógio do estabelecimento, 1 segundo cada: ninguém cruza com ninguém nem passa da meia-noite
CREATE TEMP SEQUENCE pg_temp.vez;
CREATE FUNCTION pg_temp.atender(_cliente uuid, _dias int, _servico text DEFAULT 'serv', _prof text DEFAULT 'prof', _depois interval DEFAULT '0')
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
  v_ini timestamptz := (pg_temp.hoje() - _dias + time '12:00') AT TIME ZONE (SELECT timezone FROM public.shops WHERE id = pg_temp.id('loja')) + _depois + make_interval(secs => nextval('pg_temp.vez'));
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v, pg_temp.id('loja'), pg_temp.id(_prof), pg_temp.id(_servico), _cliente, v_ini, v_ini + interval '1 second', 'confirmed', 50);
  SET LOCAL session_replication_role = origin;
  UPDATE public.appointments SET status = 'completed' WHERE id = v;
  RETURN v;
END $f$;
-- retorno que vence hoje, pronto para sair
CREATE FUNCTION pg_temp.vence_hoje(_cliente uuid) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := pg_temp.atender(_cliente, 10);
BEGIN
  UPDATE public.recommended_returns SET recommended_for = pg_temp.hoje() WHERE appointment_id = v RETURNING id INTO v;
  RETURN v;
END $f$;
-- plpgsql, e não sql: embutida na consulta de quem chama, não veria o que a mesma instrução acabou de gravar
CREATE FUNCTION pg_temp.estado(_id uuid) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  RETURN (SELECT send_state || coalesce(':' || send_reason, '') FROM public.recommended_returns WHERE id = _id);
END $f$;
CREATE FUNCTION pg_temp.fila() RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(i->>'nome', ',' ORDER BY i->>'nome'), '') FROM jsonb_array_elements(public.brizu_retornos_a_enviar(100)) i
   WHERE i->>'shop_id' = pg_temp.id('loja')::text $f$;
CREATE FUNCTION pg_temp.retrato() RETURNS text LANGUAGE sql AS $f$
  SELECT md5(coalesce((SELECT string_agg(r::text, '|' ORDER BY r.id) FROM public.recommended_returns r WHERE r.shop_id = pg_temp.id('loja')), '')
    || coalesce((SELECT l::text FROM private.brizu_retorno_automatico l WHERE l.shop_id = pg_temp.id('loja')), '')
    || (SELECT count(*) FROM public.audit_logs WHERE action LIKE 'retorno_automatico.%')) $f$;

DO $$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT id, '3484-' || nome || '-' || id || '@teste.invalid', now() FROM ids
   WHERE nome IN ('dona', 'owner', 'admin', 'manager', 'reception', 'professional', 'outro_prof', 'cliente', 'dona_de_outro', 'ex_membro');
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, address, city, ramos, plan, plan_status, claim_status, marketplace_visible, bookings_enabled)
  SELECT pg_temp.id(l.nome), pg_temp.id(l.dona), 'Teste 3484 ' || l.nome, 'teste-3484-' || pg_temp.id(l.nome), 'America/Manaus',
         now() + interval '20 days', 'Rua 1', 'Manaus', ARRAY['cilios'], 'free', 'active', 'claimed', true, true
    FROM (VALUES ('loja', 'dona'), ('outra', 'dona_de_outro')) AS l (nome, dona);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT pg_temp.id('loja'), pg_temp.id(p), p::public.member_role FROM unnest(ARRAY['owner', 'admin', 'manager', 'reception', 'professional']) p;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), pg_temp.id('outro_prof'), 'professional');
  -- o ex-membro continua ligado ao cadastro de profissional: sair da equipe tem de bastar
  INSERT INTO public.professionals (id, shop_id, user_id, name) VALUES
    (pg_temp.id('prof'), pg_temp.id('loja'), pg_temp.id('professional'), 'Ana'), (pg_temp.id('prof2'), pg_temp.id('loja'), pg_temp.id('ex_membro'), 'Bia');
  INSERT INTO public.services (id, shop_id, name, price) VALUES
    (pg_temp.id('serv'), pg_temp.id('loja'), 'Extensão de cílios', 100), (pg_temp.id('serv2'), pg_temp.id('loja'), 'Sobrancelha', 40);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'));
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed) SELECT pg_temp.id('loja'), d, '09:00', '18:00', false FROM generate_series(0, 6) d;
  SET LOCAL session_replication_role = origin;
  PERFORM private.brizu_recalcular_prontidao(ARRAY[pg_temp.id('loja'), pg_temp.id('outra')]);
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM dz23_public_projection.public_services WHERE id = pg_temp.id('serv')), 'a loja da prova não ficou no ar');
  PERFORM pg_temp.relogio(12);
END $$;

-- N
DO $$
DECLARE v_ana uuid := pg_temp.cliente('Nasce'); a uuid; b uuid; c uuid; d uuid;
BEGIN
  a := pg_temp.atender(v_ana, 5);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.recommended_returns WHERE appointment_id = a), 'N: serviço sem prazo criou retorno');
  UPDATE public.services SET return_after_days = 20 WHERE id = pg_temp.id('serv');
  PERFORM pg_temp.confere((SELECT recommended_for FROM public.recommended_returns WHERE appointment_id = a) = pg_temp.hoje() + 15, 'N: o prazo novo não valeu para quem já foi atendido');
  b := pg_temp.atender(v_ana, 2);
  PERFORM pg_temp.confere((SELECT recommended_for = pg_temp.hoje() + 18 AND created_by IS NULL AND reason IS NULL AND send_state = 'pending'
    FROM public.recommended_returns WHERE appointment_id = b), 'N: concluir não criou a data');
  c := pg_temp.atender(v_ana, 20);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.recommended_returns WHERE appointment_id = c), 'N: atendimento antigo criou convite para hoje');
  d := pg_temp.atender(v_ana, 1, 'serv2');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.recommended_returns WHERE appointment_id = d), 'N: criou para o outro serviço');
  -- b foi ajustado, a foi tirado: o prazo novo não mexe neles
  PERFORM pg_temp.como('professional', format('SELECT public.brizu_ajustar_retorno(%L, %L)::text', b, pg_temp.hoje() + 3));
  PERFORM pg_temp.como('professional', format('SELECT public.brizu_ajustar_retorno(%L, NULL)::text', a));
  UPDATE public.services SET return_after_days = 30 WHERE id = pg_temp.id('serv');
  PERFORM pg_temp.confere((SELECT recommended_for FROM public.recommended_returns WHERE appointment_id = b) = pg_temp.hoje() + 3, 'N: o prazo novo apagou o ajuste');
  PERFORM pg_temp.confere((SELECT status FROM public.recommended_returns WHERE appointment_id = a) = 'ignored', 'N: o prazo novo trouxe de volta o que foi tirado');
  PERFORM pg_temp.confere((SELECT recommended_for FROM public.recommended_returns WHERE appointment_id = c) = pg_temp.hoje() + 10, 'N: 30 dias não alcançou o atendimento de 20 dias');
  -- reservado para sair: a data nova vale, e o envio que estava a caminho é recusado
  UPDATE public.recommended_returns SET reserved_until = now() + interval '5 minutes' WHERE appointment_id = c RETURNING id INTO d;
  UPDATE public.services SET return_after_days = 25 WHERE id = pg_temp.id('serv');
  PERFORM pg_temp.confere((SELECT recommended_for FROM public.recommended_returns WHERE appointment_id = c) = pg_temp.hoje() + 5, 'N: o reservado ficou com a data antiga');
  PERFORM pg_temp.confere(public.brizu_registrar_envio_do_retorno(d, 'tentando') IS FALSE, 'N: o convite da data antiga ainda pôde sair');
  UPDATE public.services SET return_after_days = NULL WHERE id = pg_temp.id('serv');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.recommended_returns WHERE appointment_id = c), 'N: sem prazo, a data automática ficou');
  UPDATE public.services SET return_after_days = 20 WHERE id = pg_temp.id('serv');
  BEGIN
    UPDATE public.services SET return_after_days = 366 WHERE id = pg_temp.id('serv');
    RAISE EXCEPTION 'FALHOU: N: aceitou 366 dias';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  DELETE FROM public.recommended_returns WHERE shop_id = pg_temp.id('loja');
END $$;

-- A
DO $$
DECLARE
  v_ate uuid := pg_temp.atender(pg_temp.cliente('Ajusta'), 1); v_do_ex uuid; p record; v_antes text; v text;
  v_ver text := format('SELECT public.brizu_retorno_do_atendimento(%L)::text', v_ate);
  v_mudar text := format('SELECT public.brizu_ajustar_retorno(%L, %L)::jsonb->>''data''', v_ate, pg_temp.hoje() + 9);
BEGIN
  v_do_ex := pg_temp.atender(pg_temp.cliente('DoEx'), 1, 'serv', 'prof2');
  FOREACH v IN ARRAY ARRAY['outro_prof', 'cliente', 'estranho', 'dona_de_outro', 'ex_membro'] LOOP
    v_antes := pg_temp.retrato();
    PERFORM pg_temp.confere(pg_temp.como(v, v_ver) = 'ERRO: forbidden', 'A: viu: ' || v);
    PERFORM pg_temp.confere(pg_temp.como(v, v_mudar) = 'ERRO: forbidden', 'A: mudou: ' || v);
    PERFORM pg_temp.confere(pg_temp.como(v, replace(v_ver, v_ate::text, v_do_ex::text)) = 'ERRO: forbidden', 'A: viu o do ex-membro: ' || v);
    PERFORM pg_temp.confere(pg_temp.retrato() = v_antes, 'A: a recusa mudou alguma coisa: ' || v);
  END LOOP;
  FOREACH v IN ARRAY ARRAY['dona', 'owner', 'admin', 'manager', 'reception', 'professional'] LOOP
    PERFORM pg_temp.confere((pg_temp.como(v, v_ver)::jsonb->>'pode_mudar')::boolean, 'A: não viu: ' || v);
    PERFORM pg_temp.confere(pg_temp.como(v, v_mudar) = (pg_temp.hoje() + 9)::text, 'A: não mudou: ' || v);
    PERFORM pg_temp.confere((SELECT created_by FROM public.recommended_returns WHERE appointment_id = v_ate) = pg_temp.id(v), 'A: não gravou quem mudou: ' || v);
  END LOOP;
  FOR p IN SELECT * FROM (VALUES (0), (-3), (400)) AS x (dias) LOOP
    PERFORM pg_temp.confere(pg_temp.como('dona', format('SELECT public.brizu_ajustar_retorno(%L, %L)::text', v_ate, pg_temp.hoje() + p.dias)) = 'ERRO: data_fora_do_prazo',
      'A: aceitou data a ' || p.dias || ' dias');
  END LOOP;
  UPDATE public.recommended_returns SET send_state = 'sent', send_started_at = now() WHERE appointment_id = v_ate;
  PERFORM pg_temp.confere(pg_temp.como('dona', v_mudar) = 'ERRO: convite_ja_saiu', 'A: mudou depois de sair');
  -- atendimento que não foi concluído
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET status = 'no_show' WHERE id = v_do_ex;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.como('dona', replace(v_mudar, v_ate::text, v_do_ex::text)) = 'ERRO: atendimento_sem_retorno', 'A: retorno de quem faltou');
  DELETE FROM public.recommended_returns WHERE shop_id = pg_temp.id('loja');
END $$;

-- R
DO $$
DECLARE
  v_ate uuid := pg_temp.atender(pg_temp.cliente('Registra'), 1); v_id uuid; v_n integer; v jsonb;
  v_gravar text := 'SELECT public.brizu_registro_gravar(%L, ''Limpeza completa'', _retorno_em => %L, _corrige_id => %L, _motivo_correcao => %L)::text';
BEGIN
  UPDATE public.services SET return_after_days = 15 WHERE id = pg_temp.id('serv');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.recommended_returns WHERE appointment_id = v_ate AND created_by IS NULL) = 1,
    'R: a data automática não nasceu');
  v := pg_temp.como('professional', format(v_gravar, v_ate, pg_temp.hoje() + 20, NULL, NULL))::jsonb;
  PERFORM pg_temp.confere((v->>'ok')::boolean, 'R: com data automática, o registro foi recusado: ' || v::text);
  v_id := (v->>'id')::uuid;
  v := pg_temp.como('professional', format(v_gravar, v_ate, pg_temp.hoje() + 25, v_id, 'data errada'))::jsonb;
  PERFORM pg_temp.confere((v->>'ok')::boolean, 'R: a correção com data foi recusada: ' || v::text);
  v_id := (v->>'id')::uuid;
  PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and(recommended_for = pg_temp.hoje() + 25 AND status = 'recommended'
    AND created_by = pg_temp.id('professional')) FROM public.recommended_returns WHERE appointment_id = v_ate), 'R: não ficou uma data só, a nova');
  UPDATE public.recommended_returns SET send_state = 'sent', send_started_at = now() WHERE appointment_id = v_ate;
  SELECT count(*) INTO v_n FROM public.procedure_records WHERE appointment_id = v_ate;
  v := pg_temp.como('professional', format(v_gravar, v_ate, pg_temp.hoje() + 30, v_id, 'data errada'))::jsonb;
  PERFORM pg_temp.confere(v->>'code' = 'RETORNO_JA_ENVIADO', 'R: convite enviado e a data mudou: ' || v::text);
  PERFORM pg_temp.confere((SELECT count(*) FROM public.procedure_records WHERE appointment_id = v_ate) = v_n, 'R: recusou e gravou o registro');
  v := pg_temp.como('professional', format(v_gravar, v_ate, NULL, v_id, 'sem a data'))::jsonb;
  PERFORM pg_temp.confere((v->>'ok')::boolean, 'R: sem a data, o registro devia entrar: ' || v::text);
  UPDATE public.services SET return_after_days = 20 WHERE id = pg_temp.id('serv');
  DELETE FROM public.recommended_returns WHERE shop_id = pg_temp.id('loja');
END $$;

-- L
DO $$
DECLARE
  v text; v_antes text; v_painel jsonb;
  v_ver text := format('SELECT public.brizu_retorno_automatico(%L)::text', pg_temp.id('loja'));
  v_ligar text := format('SELECT public.brizu_ligar_retorno_automatico(%L, true)::jsonb->>''ligado_em''', pg_temp.id('loja'));
  v_desligar text := format('SELECT public.brizu_ligar_retorno_automatico(%L, false)::text', pg_temp.id('loja'));
BEGIN
  FOREACH v IN ARRAY ARRAY['manager', 'reception', 'professional', 'outro_prof', 'cliente', 'estranho', 'dona_de_outro', 'ex_membro'] LOOP
    v_antes := pg_temp.retrato();
    PERFORM pg_temp.confere(pg_temp.como(v, v_ligar) = 'ERRO: forbidden' AND pg_temp.como(v, v_desligar) = 'ERRO: forbidden', 'L: ligou: ' || v);
    PERFORM pg_temp.confere((pg_temp.como(v, v_ver) = 'ERRO: forbidden') = (v <> 'manager'), 'L: ver: ' || v);
    PERFORM pg_temp.confere(pg_temp.retrato() = v_antes, 'L: a recusa mudou alguma coisa: ' || v);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.como('manager', v_ver)::jsonb->>'pode_mudar' = 'false', 'L: a tela da gerência ofereceu ligar');
  FOREACH v IN ARRAY ARRAY['dona', 'owner', 'admin'] LOOP
    PERFORM pg_temp.confere(pg_temp.como(v, v_ligar) NOT LIKE 'ERRO:%', 'L: não ligou: ' || v);
    PERFORM pg_temp.confere((SELECT ligado_por FROM private.brizu_retorno_automatico WHERE shop_id = pg_temp.id('loja')) = pg_temp.id(v), 'L: quem ligou: ' || v);
    PERFORM pg_temp.confere(pg_temp.como(v, v_desligar)::jsonb->'ligado_em' = 'null'::jsonb, 'L: não desligou: ' || v);
  END LOOP;
  PERFORM pg_temp.confere((SELECT count(*) FROM public.audit_logs WHERE shop_id = pg_temp.id('loja') AND action LIKE 'retorno_automatico.%') = 6, 'L: a trilha não tem os seis passos');

  -- antes de ligar, quantas pessoas recebem e quantas ficam de fora, por motivo; duas datas da mesma pessoa contam uma
  PERFORM pg_temp.atender(pg_temp.cliente('Recebe'), 1);
  PERFORM pg_temp.atender(pg_temp.cliente('SemAceite', false), 1);
  v_painel := pg_temp.como('dona', v_ver)::jsonb;
  PERFORM pg_temp.confere(v_painel->>'recebem' = '1' AND v_painel->'de_fora' = '{"aceite": 1}'::jsonb AND v_painel->>'servicos_com_prazo' = '1'
    AND v_painel->>'pagina_no_ar' = 'true', 'L: o alcance veio ' || v_painel::text);

  -- plano vencido não liga, mas desliga
  PERFORM pg_temp.como('dona', v_ligar);
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET trial_ends_at = now() - interval '30 days' WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.como('dona', v_desligar) NOT LIKE 'ERRO:%', 'L: plano vencido não deixou desligar');
  PERFORM pg_temp.confere(pg_temp.como('dona', v_ligar) = 'ERRO: plano_sem_acesso', 'L: ligou com o plano vencido');
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET trial_ends_at = now() + interval '20 days' WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  DELETE FROM public.recommended_returns WHERE shop_id = pg_temp.id('loja');
  PERFORM pg_temp.como('dona', v_ligar);
END $$;

-- I: cada caso é uma cliente que, sem o motivo, receberia
DO $$
DECLARE r uuid; r2 uuid; c uuid; k text; v_fila text;
BEGIN
  FOREACH k IN ARRAY ARRAY['nenhum', 'retirado', 'desfeito', 'ficha', 'telefone', 'bloqueado', 'marcou', 'voltou', 'mesma_visita', 'servico', 'aceite', 'saiu', 'pagina', 'recente'] LOOP
    c := pg_temp.cliente('I-' || k);
    r := pg_temp.vence_hoje(c);
    PERFORM pg_temp.confere(private.brizu_retorno_impedimento(r) IS NULL, 'I: já nasceu barrado em ' || k || ': ' || private.brizu_retorno_impedimento(r));
    SET LOCAL session_replication_role = replica;
    CASE k
      WHEN 'nenhum' THEN NULL;
      WHEN 'retirado' THEN UPDATE public.recommended_returns SET status = 'ignored' WHERE id = r;
      WHEN 'desfeito' THEN UPDATE public.appointments SET status = 'canceled' WHERE client_id = c;
      WHEN 'ficha' THEN UPDATE public.clients SET anonimizada_em = now() WHERE id = c;
      WHEN 'telefone' THEN UPDATE public.clients SET phone = '123' WHERE id = c;
      WHEN 'bloqueado' THEN INSERT INTO private.brizu_bloqueio_da_ficha (client_id, motivo, bloqueado_por, vale_ate)
        VALUES (c, 'outro', pg_temp.id('dona'), now() + interval '1 month');
      WHEN 'marcou' THEN INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status)
        VALUES (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv2'), c, now() + interval '3 days', now() + interval '3 days 1 hour', 'pending');
      WHEN 'voltou' THEN PERFORM pg_temp.atender(c, 4, 'serv2');
      WHEN 'mesma_visita' THEN PERFORM pg_temp.atender(c, 10, 'serv2', 'prof', interval '40 minutes');
      WHEN 'servico' THEN UPDATE public.services SET active = false WHERE id = pg_temp.id('serv');
      WHEN 'aceite' THEN DELETE FROM public.client_consents WHERE client_id = c;
      WHEN 'saiu' THEN INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, revoked_at, created_at)
        VALUES (pg_temp.id('loja'), c, 'marketing', 'termo', 'v1', 'revoked', now(), now());
      WHEN 'pagina' THEN UPDATE public.shops SET marketplace_visible = false WHERE id = pg_temp.id('loja');
      WHEN 'recente' THEN
        r2 := pg_temp.vence_hoje(c);
        UPDATE public.recommended_returns SET send_state = 'sent', send_started_at = now() - interval '6 days' WHERE id = r2;
    END CASE;
    SET LOCAL session_replication_role = origin;
    PERFORM pg_temp.confere(private.brizu_retorno_impedimento(r) IS NOT DISTINCT FROM
      CASE k WHEN 'nenhum' THEN NULL WHEN 'mesma_visita' THEN NULL WHEN 'saiu' THEN 'aceite' ELSE k END,
      'I: ' || k || ' deu ' || coalesce(private.brizu_retorno_impedimento(r), 'nada'));
    SET LOCAL session_replication_role = replica;
    UPDATE public.services SET active = true WHERE id = pg_temp.id('serv');
    UPDATE public.shops SET marketplace_visible = true WHERE id = pg_temp.id('loja');
    SET LOCAL session_replication_role = origin;
  END LOOP;
  -- na fila, só quem não tem motivo (página e serviço voltaram ao ar); o definitivo se encerra, o passageiro espera
  v_fila := pg_temp.fila();
  PERFORM pg_temp.confere(v_fila = 'I-mesma_visita,I-nenhum,I-pagina,I-servico', 'I: a fila trouxe ' || v_fila);
  PERFORM pg_temp.confere((SELECT count(*) FROM public.recommended_returns WHERE shop_id = pg_temp.id('loja') AND send_state = 'not_sent') = 9,
    'I: encerrou ' || (SELECT string_agg(send_state || ':' || coalesce(send_reason, ''), ',') FROM public.recommended_returns WHERE shop_id = pg_temp.id('loja')));
  PERFORM pg_temp.confere((SELECT count(*) FROM public.recommended_returns WHERE shop_id = pg_temp.id('loja') AND send_state = 'pending' AND send_reason = 'recente') = 1, 'I: quem recebeu há 6 dias devia esperar');
  DELETE FROM public.recommended_returns WHERE shop_id = pg_temp.id('loja');
END $$;

-- E
DO $$
DECLARE r uuid; s uuid; c uuid := pg_temp.cliente('E-um'); h int; v jsonb; v_caso text;
BEGIN
  FOREACH h IN ARRAY ARRAY[8, 20, 9, 19] LOOP
    PERFORM pg_temp.relogio(h);
    DELETE FROM public.recommended_returns WHERE shop_id = pg_temp.id('loja');
    UPDATE private.brizu_retorno_automatico SET ligado_em = now() - interval '30 days' WHERE shop_id = pg_temp.id('loja');
    PERFORM pg_temp.vence_hoje(pg_temp.cliente('E-' || h));
    PERFORM pg_temp.confere((pg_temp.fila() <> '') = (h IN (9, 19)), 'E: às ' || h || 'h');
  END LOOP;
  PERFORM pg_temp.relogio(12);
  DELETE FROM public.recommended_returns WHERE shop_id = pg_temp.id('loja');

  -- reservado não sai de novo; a mesma pessoa com dois retornos recebe um
  r := pg_temp.vence_hoje(c);
  s := pg_temp.vence_hoje(c);
  PERFORM pg_temp.confere(pg_temp.fila() = 'E-um,E-um', 'E: não reservou os dois');
  PERFORM pg_temp.confere(pg_temp.fila() = '', 'E: o reservado saiu de novo');
  PERFORM pg_temp.confere(public.brizu_registrar_envio_do_retorno(r, 'tentando'), 'E: não deixou tentar');
  PERFORM pg_temp.confere(NOT public.brizu_registrar_envio_do_retorno(r, 'tentando'), 'E: tentou duas vezes');
  PERFORM pg_temp.confere(NOT public.brizu_registrar_envio_do_retorno(s, 'tentando') AND pg_temp.estado(s) = 'pending:recente', 'E: segunda divulgação no mesmo dia');
  PERFORM pg_temp.confere(public.brizu_registrar_envio_do_retorno(r, 'enviado') AND pg_temp.estado(r) = 'sent', 'E: não registrou');

  -- certamente nada saiu: volta à fila depois de 15 minutos, e não conta como divulgação
  r := pg_temp.vence_hoje(pg_temp.cliente('E-volta'));
  PERFORM pg_temp.fila();
  PERFORM public.brizu_registrar_envio_do_retorno(r, 'tentando');
  PERFORM public.brizu_registrar_envio_do_retorno(r, 'devolver', 'desconectado');
  PERFORM pg_temp.confere(pg_temp.estado(r) = 'pending:desconectado' AND pg_temp.fila() = '', 'E: devolvido saiu na hora');
  UPDATE public.recommended_returns SET reserved_until = now() - interval '1 second' WHERE id = r;
  PERFORM pg_temp.confere(pg_temp.fila() = 'E-volta', 'E: devolvido não voltou');

  -- parou no meio: pode ter saído, então nunca se repete
  PERFORM public.brizu_registrar_envio_do_retorno(r, 'tentando');
  UPDATE public.recommended_returns SET send_started_at = now() - interval '61 minutes' WHERE id = r;
  PERFORM pg_temp.confere(pg_temp.fila() = '' AND pg_temp.estado(r) = 'uncertain:interrompido', 'E: repetiu o interrompido');

  -- o que mudou entre a reserva e o envio barra; desligar também
  r := pg_temp.vence_hoje(pg_temp.cliente('E-sai'));
  PERFORM pg_temp.fila();
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.client_consents WHERE client_id = (SELECT client_id FROM public.recommended_returns WHERE id = r);
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(NOT public.brizu_registrar_envio_do_retorno(r, 'tentando') AND pg_temp.estado(r) = 'not_sent:aceite', 'E: saiu sem aceite');
  r := pg_temp.vence_hoje(pg_temp.cliente('E-desliga'));
  PERFORM pg_temp.fila();
  PERFORM pg_temp.como('dona', format('SELECT public.brizu_ligar_retorno_automatico(%L, false)::text', pg_temp.id('loja')));
  PERFORM pg_temp.confere(NOT public.brizu_registrar_envio_do_retorno(r, 'tentando') AND pg_temp.fila() = '', 'E: saiu depois de desligar');

  -- a equipe adiou, a reserva venceu ou passou das 20h entre a reserva e o envio: não sai, e continua na fila
  PERFORM pg_temp.como('dona', format('SELECT public.brizu_ligar_retorno_automatico(%L, true)::text', pg_temp.id('loja')));
  UPDATE private.brizu_retorno_automatico SET ligado_em = now() - interval '30 days' WHERE shop_id = pg_temp.id('loja');
  DELETE FROM public.recommended_returns WHERE id = r;
  FOREACH v_caso IN ARRAY ARRAY['adiou', 'venceu', 'relogio', 'nada'] LOOP
    s := pg_temp.vence_hoje(pg_temp.cliente('E-' || v_caso));
    PERFORM pg_temp.confere(pg_temp.fila() = 'E-' || v_caso, 'E: não reservou: ' || v_caso);
    CASE v_caso
      WHEN 'adiou' THEN PERFORM pg_temp.confere(pg_temp.como('dona', format('SELECT public.brizu_ajustar_retorno((SELECT appointment_id FROM public.recommended_returns WHERE id = %L), %L)::text',
        s, pg_temp.hoje() + 1)) NOT LIKE 'ERRO:%', 'E: não adiou');
      WHEN 'venceu' THEN UPDATE public.recommended_returns SET reserved_until = now() - interval '1 second' WHERE id = s;
      WHEN 'relogio' THEN PERFORM pg_temp.relogio(20);
      ELSE NULL;
    END CASE;
    PERFORM pg_temp.confere(public.brizu_registrar_envio_do_retorno(s, 'tentando') = (v_caso = 'nada'), 'E: antes de sair, ' || v_caso);
    PERFORM pg_temp.confere(pg_temp.estado(s) = CASE WHEN v_caso = 'nada' THEN 'sending' ELSE 'pending' END, 'E: estado, ' || v_caso);
    PERFORM pg_temp.relogio(12);
    DELETE FROM public.recommended_returns WHERE id = s;
  END LOOP;
  PERFORM pg_temp.como('dona', format('SELECT public.brizu_ligar_retorno_automatico(%L, false)::text', pg_temp.id('loja')));
  r := pg_temp.vence_hoje(pg_temp.cliente('E-atrasado'));

  -- ligar de novo não manda o que venceu antes; e o que passou de 7 dias desiste
  PERFORM pg_temp.como('dona', format('SELECT public.brizu_ligar_retorno_automatico(%L, true)::text', pg_temp.id('loja')));
  UPDATE public.recommended_returns SET recommended_for = pg_temp.hoje() - 1, reserved_until = NULL WHERE id = r;
  PERFORM pg_temp.confere(pg_temp.fila() = '' AND pg_temp.estado(r) = 'pending', 'E: ao ligar, mandou atrasado');
  UPDATE private.brizu_retorno_automatico SET ligado_em = now() - interval '30 days' WHERE shop_id = pg_temp.id('loja');
  UPDATE public.recommended_returns SET recommended_for = pg_temp.hoje() - 8 WHERE id = r;
  PERFORM pg_temp.confere(pg_temp.fila() = '' AND pg_temp.estado(r) = 'not_sent:prazo', 'E: mandou depois de 7 dias');

  -- o que vai para o servidor não diz o serviço
  r := pg_temp.vence_hoje(pg_temp.cliente('E-texto'));
  SELECT i INTO v FROM jsonb_array_elements(public.brizu_retornos_a_enviar(100)) i WHERE i->>'id' = r::text;
  PERFORM pg_temp.confere(v::text !~* 'c[ií]lios|servi' AND v::text NOT LIKE '%' || pg_temp.id('serv') || '%' AND v->>'codigo' ~ '^[0-9a-f]{32}$', 'E: o convite leva ' || v::text);

  -- U
  PERFORM public.brizu_registrar_envio_do_retorno(r, 'tentando');
  PERFORM pg_temp.confere(public.brizu_abrir_retorno(v->>'slug', v->>'codigo') = pg_temp.id('serv'), 'U: o código não abriu');
  PERFORM pg_temp.confere(public.brizu_abrir_retorno((SELECT slug FROM public.shops WHERE id = pg_temp.id('outra')), v->>'codigo') IS NULL
    AND public.brizu_abrir_retorno(v->>'slug', 'nada') IS NULL AND public.brizu_abrir_retorno(NULL, NULL) IS NULL, 'U: abriu fora do lugar');
  UPDATE public.recommended_returns SET send_started_at = now() - interval '61 days' WHERE id = r;
  PERFORM pg_temp.confere(public.brizu_abrir_retorno(v->>'slug', v->>'codigo') IS NULL, 'U: código velho ainda abre');
END $$;

-- C
DO $$
DECLARE c uuid := pg_temp.cliente('C-um'); r uuid; k uuid := gen_random_uuid(); d uuid := gen_random_uuid(); o uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.whatsapp_campaigns (id, shop_id, name, message, status) VALUES (k, pg_temp.id('loja'), 'Promo', 'Promo', 'sending');
  INSERT INTO public.whatsapp_campaign_recipients (id, campaign_id, shop_id, client_id, phone, status, sent_at, outbox_event_id)
  VALUES (d, k, pg_temp.id('loja'), c, '11934840000', 'sent', now() - interval '6 days', NULL);
  SET LOCAL session_replication_role = origin;
  r := pg_temp.vence_hoje(c);
  PERFORM pg_temp.confere(private.brizu_retorno_impedimento(r) = 'recente', 'C: retorno 6 dias depois da campanha');
  UPDATE public.whatsapp_campaign_recipients SET sent_at = now() - interval '8 days' WHERE id = d;
  PERFORM pg_temp.confere(private.brizu_retorno_impedimento(r) IS NULL, 'C: 8 dias depois ainda barra');
  -- o contrário: retorno enviado, campanha pulada com o motivo à vista
  PERFORM pg_temp.fila();
  PERFORM public.brizu_registrar_envio_do_retorno(r, 'tentando');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.outbox_events (id, tenant_id, event_id, event_type, aggregate_id, channel)
  VALUES (o, pg_temp.id('loja'), gen_random_uuid(), 'WHATSAPP_REPLY_REQUESTED', d, 'whatsapp');
  UPDATE public.whatsapp_campaign_recipients SET status = 'pending', sent_at = NULL, outbox_event_id = o WHERE id = d;
  SET LOCAL session_replication_role = origin;
  PERFORM public.dz23_begin_whatsapp_campaign_delivery(d, o, gen_random_uuid(), true);
  PERFORM pg_temp.confere((SELECT status || ':' || error FROM public.whatsapp_campaign_recipients WHERE id = d) = 'skipped:divulgacao_ha_menos_de_7_dias', 'C: a campanha saiu junto com o retorno');
  -- o próprio destinatário em andamento não se barra
  UPDATE public.whatsapp_campaign_recipients SET status = 'processing' WHERE id = d;
  UPDATE public.recommended_returns SET send_started_at = now() - interval '8 days' WHERE id = r;
  PERFORM pg_temp.confere(NOT private.brizu_divulgacao_recente(pg_temp.id('loja'), c, d) AND private.brizu_divulgacao_recente(pg_temp.id('loja'), c), 'C: o destinatário barrou a si mesmo');

  -- D: a pessoa confirmou que a ficha é dela; sem isso a cópia não abre o que é da ficha
  INSERT INTO private.brizu_ficha_ligada (client_id, user_id, so_telefone, confirmada_em) VALUES (c, c, true, now());
  UPDATE public.recommended_returns SET send_state = 'sent' WHERE id = r;
  PERFORM pg_temp.confere(public.exportar_dados_do_titular(c)::text LIKE '%"convite_enviado_em": "%', 'D: a cópia do titular não diz quando o convite saiu');
END $$;

-- Permissões
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid, p.proname, n.nspname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE p.proname IN ('brizu_retorno_ao_concluir', 'brizu_retorno_ao_mudar_prazo', 'brizu_divulgacao_recente', 'brizu_retorno_impedimento',
              'brizu_retorno_pode_mexer', 'brizu_retorno_barrar', 'brizu_travar_divulgacao', 'brizu_retorno_do_atendimento', 'brizu_ajustar_retorno',
              'brizu_retorno_automatico', 'brizu_ligar_retorno_automatico', 'brizu_retornos_a_enviar', 'brizu_registrar_envio_do_retorno', 'brizu_abrir_retorno') LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f.oid, 'EXECUTE'), 'visitante executa ' || f.proname);
    PERFORM pg_temp.confere(has_function_privilege('authenticated', f.oid, 'EXECUTE')
      = (f.nspname = 'public' AND f.proname NOT IN ('brizu_retornos_a_enviar', 'brizu_registrar_envio_do_retorno', 'brizu_abrir_retorno')), 'permissão errada em ' || f.proname);
  END LOOP;
  PERFORM pg_temp.confere(NOT has_table_privilege('authenticated', 'public.recommended_returns', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'private.brizu_retorno_automatico', 'SELECT')
    AND NOT has_table_privilege('service_role', 'private.brizu_retorno_automatico', 'SELECT'), 'tabela aberta');
END $$;

ROLLBACK;
