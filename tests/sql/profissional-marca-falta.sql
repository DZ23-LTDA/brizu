-- O profissional marca FALTA no PRÓPRIO atendimento (migração 20261124002980).
-- Pela API de verdade: sessão authenticator, com o papel e o JWT de cada pessoa (por
-- isso roda como supabase_admin; ver scripts/test-db-local.mjs).
--   pode: o profissional do atendimento (membro 'professional', ativo, ligado ao
--     profissional do atendimento) marca falta de pendente ou confirmado; o evento
--     de cobrança nasce na MESMA transação com o valor da política da loja; o
--     histórico registra quem (o profissional); repetir é idempotente.
--   não pode (NAO_ENCONTRADO, igual a "não existe", e nada muda): o outro
--     profissional da loja, o profissional de outra loja, o profissional inativo,
--     o usuário só cliente (sem vínculo), quem não é da loja; voltar a pendente segue só
--     do operador; cliente que já chegou não vira falta (JA_CHEGOU); loja em modo
--     leitura recusa.
--   a falta do profissional só vale 15 minutos DEPOIS do horário marcado (AINDA_NAO_COMECOU) e nunca de novo numa falta
--     que a gerência já desfez (FALTA_DESFEITA).
--   segue valendo: a recepção marca a falta de qualquer atendimento da loja, também antes do horário.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.confere(boolean, text) TO PUBLIC;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;

-- montagem (sem os gatilhos: atendimentos em estados prontos)
DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_recep uuid := gen_random_uuid();
  v_ana uuid := gen_random_uuid(); v_beto uuid := gen_random_uuid();
  v_caio uuid := gen_random_uuid(); v_cli_u uuid := gen_random_uuid();
  v_fora uuid := gen_random_uuid(); v_eva uuid := gen_random_uuid();
  v_dona_b uuid := gen_random_uuid(); v_dora uuid := gen_random_uuid();
  v_dona_r uuid := gen_random_uuid(); v_rui_u uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_loja_r uuid;
  v_p_ana uuid; v_p_beto uuid; v_p_caio uuid; v_p_eva uuid; v_p_dora uuid; v_p_rui uuid;
  v_serv uuid; v_serv_b uuid; v_serv_r uuid; v_cli uuid; v_cli_b uuid; v_cli_r uuid;
  v_id uuid; v_agora constant timestamptz := now();
  v_i integer := 0;
  x record;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-pf-dona-' || v_dona || '@teste.invalid'),
    (v_recep, 'prova-pf-recep-' || v_recep || '@teste.invalid'),
    (v_ana, 'prova-pf-ana-' || v_ana || '@teste.invalid'),
    (v_beto, 'prova-pf-beto-' || v_beto || '@teste.invalid'),
    (v_caio, 'prova-pf-caio-' || v_caio || '@teste.invalid'),
    (v_cli_u, 'prova-pf-cli-' || v_cli_u || '@teste.invalid'),
    (v_fora, 'prova-pf-fora-' || v_fora || '@teste.invalid'),
    (v_eva, 'prova-pf-eva-' || v_eva || '@teste.invalid'),
    (v_dona_b, 'prova-pf-donab-' || v_dona_b || '@teste.invalid'),
    (v_dora, 'prova-pf-dora-' || v_dora || '@teste.invalid'),
    (v_dona_r, 'prova-pf-donar-' || v_dona_r || '@teste.invalid'),
    (v_rui_u, 'prova-pf-rui-' || v_rui_u || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova falta A', 'prova-pf-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova falta B', 'prova-pf-b-' || replace(v_dona_b::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja_b;
  -- loja R: suspensa pela plataforma (só vencida, ela encerraria o que existe: 20261124003389)
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, plan_status)
  VALUES (ARRAY['barbearia'], v_dona_r, 'Prova falta R', 'prova-pf-r-' || replace(v_dona_r::text, '-', ''), NULL, 'canceled')
  RETURNING id INTO v_loja_r;
  UPDATE public.shops SET suspensa_em = now() WHERE id = v_loja_r;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_recep, 'reception'),
    (v_loja, v_ana, 'professional'), (v_loja, v_beto, 'professional'),
    (v_loja, v_caio, 'professional'),
    (v_loja_b, v_dona_b, 'owner'), (v_loja_b, v_dora, 'professional'),
    (v_loja_r, v_dona_r, 'owner'), (v_loja_r, v_rui_u, 'professional')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_ana, true) RETURNING id INTO v_p_ana;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Beto', v_beto, true) RETURNING id INTO v_p_beto;
  -- Caio saiu da equipe: o cadastro de profissional está inativo
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Caio', v_caio, false) RETURNING id INTO v_p_caio;
  -- Eva saiu da equipe: o cadastro de profissional segue ativo, mas ela não é mais membro da loja
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Eva', v_eva, true) RETURNING id INTO v_p_eva;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja_b, 'Dora', v_dora, true) RETURNING id INTO v_p_dora;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja_r, 'Rui', v_rui_u, true) RETURNING id INTO v_p_rui;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja_b, 'Corte', 80, 60) RETURNING id INTO v_serv_b;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja_r, 'Corte', 80, 60) RETURNING id INTO v_serv_r;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente A', '11900000301') RETURNING id INTO v_cli;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_b, 'Cliente B', '11900000302') RETURNING id INTO v_cli_b;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_r, 'Cliente R', '11900000303') RETURNING id INTO v_cli_r;
  -- política da loja A: falta cobra 50% do serviço (R$ 40,00 de R$ 80,00)
  INSERT INTO public.barber_cancellation_policies (shop_id, enabled, no_show_percent) VALUES (v_loja, true, 50);

  INSERT INTO ids VALUES ('dona', v_dona), ('recep', v_recep), ('ana', v_ana), ('beto', v_beto),
    ('caio', v_caio), ('cliente', v_cli_u), ('fora', v_fora), ('eva', v_eva), ('dona_b', v_dona_b), ('dora', v_dora),
    ('rui', v_rui_u), ('loja', v_loja);

  FOR x IN SELECT * FROM (VALUES
    ('A1', 'ana', 'pending', false),
    ('A2', 'ana', 'confirmed', false),
    ('A3', 'ana', 'confirmed', true),     -- cliente já chegou
    ('A4', 'ana', 'confirmed', false),    -- para a prova de "voltar a pendente"
    ('A5', 'ana', 'pending', false),      -- para a recepção
    ('B1', 'beto', 'pending', false),
    ('B2', 'beto', 'confirmed', false),
    ('C1', 'caio', 'confirmed', false)
  ) AS t(n, quem, st, chegou) LOOP
    -- cada atendimento num horário próprio, JÁ COMEÇADO (a falta do profissional só vale depois do horário;
    -- o banco barra sobreposição do mesmo profissional)
    v_i := v_i + 1;
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price,
                                     checked_in_at)
    VALUES (v_loja,
            CASE x.quem WHEN 'ana' THEN v_p_ana WHEN 'beto' THEN v_p_beto ELSE v_p_caio END,
            v_serv, v_cli, v_agora - v_i * interval '2 hours', v_agora - v_i * interval '2 hours' + interval '1 hour',
            x.st::public.appointment_status, 80,
            CASE WHEN x.chegou THEN v_agora - interval '5 minutes' END)
    RETURNING id INTO v_id;
    INSERT INTO ids VALUES (x.n, v_id);
  END LOOP;
  -- F1: atendimento da Ana que ainda não começou
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_p_ana, v_serv, v_cli, v_agora + interval '3 hours', v_agora + interval '4 hours', 'confirmed', 80)
  RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('F1', v_id);
  -- G1: começou há 14 minutos (dentro da tolerância de 15) e G2: há 16 (passada a tolerância)
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_p_ana, v_serv, v_cli, v_agora - interval '14 minutes', v_agora + interval '46 minutes', 'confirmed', 80)
  RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('G1', v_id);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_p_beto, v_serv, v_cli, v_agora - interval '16 minutes', v_agora + interval '44 minutes', 'confirmed', 80)
  RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('G2', v_id);
  -- E1: atendimento da Eva (ex-membro), já começado
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_p_eva, v_serv, v_cli, v_agora - interval '1 hour', v_agora - interval '30 minutes', 'confirmed', 80)
  RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('E1', v_id);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja_b, v_p_dora, v_serv_b, v_cli_b, v_agora + interval '2 hours', v_agora + interval '3 hours', 'confirmed', 80)
  RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('D1', v_id);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja_r, v_p_rui, v_serv_r, v_cli_r, v_agora + interval '2 hours', v_agora + interval '3 hours', 'confirmed', 80)
  RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('R1', v_id);
  -- os gatilhos voltam para o resto da prova (histórico, plano, falta)
  SET LOCAL session_replication_role = origin;
END $$;

CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
CREATE FUNCTION pg_temp.situacao(_n text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT status::text FROM public.appointments WHERE id = (SELECT id FROM ids WHERE nome = _n)
$f$;
CREATE FUNCTION pg_temp.eventos(_n text) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT count(*) FROM public.barber_no_show_events
   WHERE appointment_id = (SELECT id FROM ids WHERE nome = _n)
$f$;
-- a falta no histórico: quem marcou, de que situação e por qual origem (uma linha por atendimento)
CREATE FUNCTION pg_temp.historico_da_falta(_n text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT string_agg(h.feito_por::text || '|' || h.de::text || '|' || h.origem, ' ; ')
    FROM public.appointment_status_history h
   WHERE h.appointment_id = (SELECT id FROM ids WHERE nome = _n) AND h.evento = 'status' AND h.para = 'no_show'
$f$;
CREATE FUNCTION pg_temp.linhas_da_falta(_n text) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT count(*) FROM public.appointment_status_history h
   WHERE h.appointment_id = (SELECT id FROM ids WHERE nome = _n) AND h.evento = 'status' AND h.para = 'no_show'
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(text), pg_temp.situacao(text), pg_temp.eventos(text),
  pg_temp.historico_da_falta(text), pg_temp.linhas_da_falta(text) TO PUBLIC;

-- daqui em diante, como a API: sessão authenticator
SET LOCAL SESSION AUTHORIZATION authenticator;

-- ===== o profissional do atendimento marca falta (pendente e confirmado)
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('ana'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('A1'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND r ->> 'status' = 'no_show'
    AND (r ->> 'idempotente')::boolean IS FALSE,
    'Ana deveria marcar falta no pendente dela, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.situacao('A1') = 'no_show', 'A1 deveria ficar como falta');
  -- o evento de cobrança nasce junto, com o valor da política (50% de 80)
  PERFORM pg_temp.confere(r ->> 'event_id' IS NOT NULL AND (r ->> 'charge_amount')::numeric = 40.00,
    'a cobrança da falta deveria ser 40,00, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.eventos('A1') = 1, 'A1 deveria ter exatamente um evento de cobrança');
  -- o histórico registra QUEM marcou (o profissional) e de onde veio
  PERFORM pg_temp.confere(pg_temp.historico_da_falta('A1') = pg_temp.id('ana')::text || '|pending|equipe',
    'o histórico da falta de A1 deveria registrar a Ana pela equipe, veio ' || coalesce(pg_temp.historico_da_falta('A1'), 'nenhum'));

  PERFORM pg_temp.como(pg_temp.id('ana'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('A2'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.situacao('A2') = 'no_show',
    'Ana deveria marcar falta no confirmado dela, veio ' || r::text);

  -- repetir é idempotente: um evento só, a mesma cobrança
  PERFORM pg_temp.como(pg_temp.id('ana'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('A1'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'idempotente')::boolean,
    'repetir a falta deveria ser idempotente, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.eventos('A1') = 1, 'repetir não pode gravar um segundo evento');
  PERFORM pg_temp.confere(pg_temp.linhas_da_falta('A1') = 1, 'repetir não pode gravar um segundo histórico');
END $$;

-- ===== quem NÃO pode: NAO_ENCONTRADO, igual a "não existe", e nada muda
DO $$
DECLARE r jsonb; p record;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('beto',    'A4', 'o outro profissional da mesma loja'),
    ('eva',     'E1', 'o ex-membro (cadastro de profissional ativo, sem vínculo de membro)'),
    ('dora',    'A4', 'o profissional de outra loja'),
    ('caio',    'C1', 'o profissional com cadastro inativo'),
    ('cliente', 'B1', 'o usuário só cliente, sem vínculo com a loja'),
    ('fora',    'B1', 'quem não é da loja'),
    ('ana',     'B1', 'a Ana no atendimento do Beto'),
    ('ana',     'D1', 'a Ana no atendimento de outra loja')
  ) AS t(quem, alvo, descricao) LOOP
    PERFORM pg_temp.como(pg_temp.id(p.quem));
    r := public.brizu_mudar_status_atendimento(pg_temp.id(p.alvo), 'no_show');
    RESET ROLE;
    PERFORM pg_temp.confere(r ->> 'code' = 'NAO_ENCONTRADO',
      p.descricao || ' deveria receber NAO_ENCONTRADO, veio ' || r::text);
    PERFORM pg_temp.confere(pg_temp.situacao(p.alvo) <> 'no_show', p.alvo || ' não pode virar falta por ' || p.descricao);
    PERFORM pg_temp.confere(pg_temp.eventos(p.alvo) = 0, p.alvo || ' não pode ganhar evento de cobrança por ' || p.descricao);
  END LOOP;
  -- o inexistente responde igual (não revela se o atendimento existe)
  PERFORM pg_temp.como(pg_temp.id('beto'));
  r := public.brizu_mudar_status_atendimento(gen_random_uuid(), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'NAO_ENCONTRADO', 'atendimento inexistente deveria dar NAO_ENCONTRADO, veio ' || r::text);
END $$;

-- ===== antes do horário: só o operador (a falta gera cobrança prevista)
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('ana'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('F1'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'AINDA_NAO_COMECOU', 'falta antes do horário deveria dar AINDA_NAO_COMECOU, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.situacao('F1') = 'confirmed' AND pg_temp.eventos('F1') = 0,
    'F1 deveria ficar confirmado e sem cobrança');
  -- dentro da tolerância (começou há 14 min): ainda não; passada (há 16 min): vale
  PERFORM pg_temp.como(pg_temp.id('ana'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('G1'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'AINDA_NAO_COMECOU' AND pg_temp.situacao('G1') = 'confirmed' AND pg_temp.eventos('G1') = 0,
    'G1 dentro da tolerância deveria dar AINDA_NAO_COMECOU, veio ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('beto'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('G2'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.situacao('G2') = 'no_show' AND pg_temp.eventos('G2') = 1,
    'G2 passada a tolerância deveria virar falta, veio ' || r::text);
  -- o profissional segue podendo confirmar e chegar no que ainda não começou; a recepção marca a falta quando quiser
  PERFORM pg_temp.como(pg_temp.id('recep'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('F1'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.situacao('F1') = 'no_show',
    'a recepção (operador) segue marcando a falta antes do horário, veio ' || r::text);
END $$;

-- ===== a gerência desfez a falta: o profissional não a reabre
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('ana'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('A2'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.situacao('A2') = 'no_show' AND pg_temp.eventos('A2') = 1,
    'Ana deveria marcar A2 como falta, veio ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_desfazer_falta(pg_temp.id('A2'), 'a cliente avisou e estava na loja');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.situacao('A2') <> 'no_show',
    'a dona deveria desfazer a falta de A2, veio ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('ana'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('A2'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'FALTA_DESFEITA', 'a falta desfeita não reabre pelo profissional, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.situacao('A2') <> 'no_show', 'A2 não pode voltar a ser falta pelo profissional');
END $$;

-- ===== o sinal "falta desfeita" da tela: só o que o chamador vê
DO $$
DECLARE r uuid[];
BEGIN
  -- A2 teve a falta desfeita pela dona (bloco acima); A1 tem falta ativa; B1 é do Beto
  PERFORM pg_temp.como(pg_temp.id('ana'));
  SELECT coalesce(array_agg(x), '{}') INTO r
    FROM public.brizu_atendimentos_com_falta_desfeita(
      ARRAY[pg_temp.id('A1'), pg_temp.id('A2'), pg_temp.id('B1'), pg_temp.id('D1')]) x;
  RESET ROLE;
  PERFORM pg_temp.confere(r = ARRAY[pg_temp.id('A2')], 'a Ana deveria ver só A2 como falta desfeita, veio ' || r::text);
  -- o colega não vê o atendimento da Ana, e quem não é da loja não vê nada
  PERFORM pg_temp.como(pg_temp.id('beto'));
  SELECT coalesce(array_agg(x), '{}') INTO r FROM public.brizu_atendimentos_com_falta_desfeita(ARRAY[pg_temp.id('A2')]) x;
  RESET ROLE;
  PERFORM pg_temp.confere(cardinality(r) = 0, 'o Beto não deveria ver a falta desfeita da Ana, veio ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('fora'));
  SELECT coalesce(array_agg(x), '{}') INTO r FROM public.brizu_atendimentos_com_falta_desfeita(ARRAY[pg_temp.id('A2')]) x;
  RESET ROLE;
  PERFORM pg_temp.confere(cardinality(r) = 0, 'quem não é da loja não vê nada, veio ' || r::text);
  -- a recepção (operador) vê
  PERFORM pg_temp.como(pg_temp.id('recep'));
  SELECT coalesce(array_agg(x), '{}') INTO r FROM public.brizu_atendimentos_com_falta_desfeita(ARRAY[pg_temp.id('A2')]) x;
  RESET ROLE;
  PERFORM pg_temp.confere(r = ARRAY[pg_temp.id('A2')], 'a recepção deveria ver A2, veio ' || r::text);
END $$;

-- ===== voltar a pendente segue só do operador
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('ana'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('A4'), 'pending');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'NAO_ENCONTRADO', 'o profissional não volta a pendente, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.situacao('A4') = 'confirmed', 'A4 deveria ficar confirmado');
  PERFORM pg_temp.como(pg_temp.id('recep'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('A4'), 'pending');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.situacao('A4') = 'pending',
    'a recepção continua voltando a pendente, veio ' || r::text);
END $$;

-- ===== cliente que já chegou não vira falta, nem para o profissional
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('ana'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('A3'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'JA_CHEGOU', 'quem já chegou não vira falta, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.situacao('A3') = 'confirmed' AND pg_temp.eventos('A3') = 0,
    'A3 deveria ficar confirmado e sem cobrança');
END $$;

-- ===== loja em modo leitura recusa o profissional
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('rui'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('R1'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'LOJA_SOMENTE_LEITURA', 'loja em modo leitura deveria recusar, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.situacao('R1') = 'confirmed' AND pg_temp.eventos('R1') = 0,
    'R1 deveria ficar confirmado e sem cobrança');
END $$;

-- ===== a recepção segue marcando a falta de qualquer atendimento da loja
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recep'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('B2'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.situacao('B2') = 'no_show' AND pg_temp.eventos('B2') = 1,
    'a recepção deveria marcar a falta de B2, veio ' || r::text);
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('A5'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.situacao('A5') = 'no_show',
    'a dona deveria marcar a falta de A5, veio ' || r::text);
END $$;

RESET SESSION AUTHORIZATION;

-- ===== a função continua sem EXECUTE para anon
DO $$
BEGIN
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.brizu_atendimentos_com_falta_desfeita(uuid[])', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.brizu_atendimentos_com_falta_desfeita(uuid[])', 'EXECUTE'),
    'o sinal de falta desfeita: authenticated sim, anon não');
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.brizu_mudar_status_atendimento(uuid, text)', 'EXECUTE'),
    'anon não pode executar brizu_mudar_status_atendimento');
  PERFORM pg_temp.confere(has_function_privilege('authenticated', 'public.brizu_mudar_status_atendimento(uuid, text)', 'EXECUTE'),
    'authenticated executa brizu_mudar_status_atendimento (a função decide quem)');
  PERFORM pg_temp.confere(NOT has_function_privilege('service_role', 'public.brizu_mudar_status_atendimento(uuid, text)', 'EXECUTE'),
    'service_role (sem uid) não executa brizu_mudar_status_atendimento');
  RAISE NOTICE 'OK: o profissional marca falta só no próprio atendimento';
END $$;

ROLLBACK;
