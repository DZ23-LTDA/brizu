-- Check-in pelo QR com janela de horário e "desfazer chegada" (migração
-- 20261124001950). Pela API de verdade: sessão authenticator, com o papel e o JWT
-- de cada pessoa (por isso roda como supabase_admin; ver scripts/test-db-local.mjs).
--   desfazer chegada: só a dona e a gerência (owner/admin/manager), com motivo;
--     recepção, profissional, dona de outra loja e anon não; loja em modo leitura
--     recusa; atendimento encerrado mantém a chegada; repetir é idempotente;
--     depois de desfeita, o atendimento pode virar falta; histórico com quem,
--     motivo e a chegada desfeita; authenticated sem UPDATE direto.
--   QR (servidor): chegada nova só de 30 min antes do início até o fim previsto
--     (FORA_DO_HORARIO antes e depois, sem gravar nada); já registrada, falta e
--     encerrado respondem igual em qualquer horário; anon e authenticated não
--     executam.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.servidor() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  EXECUTE 'SET LOCAL ROLE service_role';
END $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.servidor(), pg_temp.confere(boolean, text) TO PUBLIC;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;

-- montagem (sem os gatilhos: atendimentos no passado e em estados prontos)
DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_gerente uuid := gen_random_uuid();
  v_recep uuid := gen_random_uuid(); v_prof_u uuid := gen_random_uuid();
  v_dona_b uuid := gen_random_uuid(); v_dona_r uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_loja_r uuid; v_prof uuid; v_prof_r uuid;
  v_serv uuid; v_serv_r uuid; v_cli uuid; v_cli_r uuid; v_id uuid;
  v_agora constant timestamptz := now();
  x record;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-chegada-dona-' || v_dona || '@teste.invalid'),
    (v_gerente, 'prova-chegada-gerente-' || v_gerente || '@teste.invalid'),
    (v_recep, 'prova-chegada-recep-' || v_recep || '@teste.invalid'),
    (v_prof_u, 'prova-chegada-prof-' || v_prof_u || '@teste.invalid'),
    (v_dona_b, 'prova-chegada-donab-' || v_dona_b || '@teste.invalid'),
    (v_dona_r, 'prova-chegada-donar-' || v_dona_r || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova chegada A', 'prova-chegada-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova chegada B', 'prova-chegada-b-' || replace(v_dona_b::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja_b;
  -- loja R: suspensa pela plataforma (só vencida, ela encerraria o que existe: 20261124003389)
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, plan_status)
  VALUES (ARRAY['barbearia'], v_dona_r, 'Prova chegada R', 'prova-chegada-r-' || replace(v_dona_r::text, '-', ''), NULL, 'canceled')
  RETURNING id INTO v_loja_r;
  UPDATE public.shops SET suspensa_em = now() WHERE id = v_loja_r;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_gerente, 'manager'), (v_loja, v_recep, 'reception'),
    (v_loja, v_prof_u, 'professional'), (v_loja_b, v_dona_b, 'owner'), (v_loja_r, v_dona_r, 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_prof_u, true) RETURNING id INTO v_prof;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja_r, 'Rui', true) RETURNING id INTO v_prof_r;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja_r, 'Corte', 80, 60) RETURNING id INTO v_serv_r;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente A', '11900000201') RETURNING id INTO v_cli;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_r, 'Cliente R', '11900000203') RETURNING id INTO v_cli_r;

  INSERT INTO ids VALUES ('dona', v_dona), ('gerente', v_gerente), ('recep', v_recep),
    ('prof', v_prof_u), ('dona_b', v_dona_b), ('dona_r', v_dona_r), ('loja', v_loja);

  FOR x IN SELECT * FROM (VALUES
    -- desfazer chegada
    ('C1', interval '2 days', 'confirmed', true),
    ('C3', interval '3 days', 'pending', true),
    ('C2', interval '-2 days', 'completed', true),
    -- QR
    ('Q1', interval '10 minutes', 'confirmed', false),    -- dentro (começa em 10 min)
    ('Q3', interval '-30 minutes', 'pending', false),     -- dentro (em andamento)
    ('Q8', interval '-20 minutes', 'pending', false),     -- dentro; status muda depois da chegada
    ('Q2', interval '2 days', 'confirmed', false),        -- fora (cedo demais)
    ('Q0', interval '31 minutes', 'confirmed', false),    -- fora por 1 min
    ('Q4', interval '-2 hours', 'confirmed', false),      -- fora (já acabou)
    ('Q5', interval '2 days', 'no_show', false),          -- falta, longe
    ('Q6', interval '2 days', 'canceled', false),         -- encerrado, longe
    ('Q7', interval '2 days', 'confirmed', true)          -- já chegou, longe
  ) AS t(n, desloc, st, chegou) LOOP
    -- um profissional por atendimento (os horários se cruzam de propósito)
    INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prof ' || x.n, true)
    RETURNING id INTO v_prof;
    -- (o token do QR vem do gatilho set_checkin_token, desligado na montagem)
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price,
                                     checked_in_at, check_in_token)
    VALUES (v_loja, v_prof, v_serv, v_cli, v_agora + x.desloc, v_agora + x.desloc + interval '1 hour',
            x.st::public.appointment_status, 80,
            CASE WHEN x.chegou THEN v_agora - interval '5 minutes' END,
            encode(extensions.gen_random_bytes(16), 'hex'))
    RETURNING id INTO v_id;
    INSERT INTO ids VALUES (x.n, v_id);
  END LOOP;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, checked_in_at)
  VALUES (v_loja_r, v_prof_r, v_serv_r, v_cli_r, v_agora + interval '1 day', v_agora + interval '1 day 1 hour', 'confirmed', 80, v_agora)
  RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('R1', v_id);
  -- os gatilhos voltam para o resto da prova (histórico, plano, falta)
  SET LOCAL session_replication_role = origin;
END $$;

CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
CREATE FUNCTION pg_temp.chegou(_n text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT checked_in_at IS NOT NULL FROM public.appointments WHERE id = (SELECT id FROM ids WHERE nome = _n)
$f$;
CREATE FUNCTION pg_temp.token(_n text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT check_in_token FROM public.appointments WHERE id = (SELECT id FROM ids WHERE nome = _n)
$f$;
CREATE FUNCTION pg_temp.situacao(_n text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT status::text FROM public.appointments WHERE id = (SELECT id FROM ids WHERE nome = _n)
$f$;
-- uma mudança de status registrada DEPOIS da chegada (confirmação posterior da
-- loja ou do cliente): grava o evento como o gatilho gravaria
CREATE FUNCTION pg_temp.status_depois(_n text) RETURNS void LANGUAGE sql SECURITY DEFINER AS $f$
  INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, origem)
  SELECT a.id, a.shop_id, 'status', a.status, a.status, 'equipe'
    FROM public.appointments a WHERE a.id = (SELECT id FROM ids WHERE nome = _n)
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(text), pg_temp.chegou(text), pg_temp.token(text), pg_temp.situacao(text),
  pg_temp.status_depois(text) TO PUBLIC;

-- daqui em diante, como a API: sessão authenticator
SET LOCAL SESSION AUTHORIZATION authenticator;

-- ===== desfazer chegada: quem NÃO pode
DO $$
DECLARE r jsonb; p record;
BEGIN
  FOR p IN SELECT * FROM (VALUES ('recep'), ('prof'), ('dona_b')) AS t(quem) LOOP
    PERFORM pg_temp.como(pg_temp.id(p.quem));
    r := public.brizu_desfazer_chegada(pg_temp.id('C1'), 'tentativa de quem não pode');
    RESET ROLE;
    PERFORM pg_temp.confere(r ->> 'code' = 'NAO_ENCONTRADO', p.quem || ' deveria receber NAO_ENCONTRADO, veio ' || r::text);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.chegou('C1'), 'quem não pode não pode tirar a chegada de C1');
END $$;

-- ===== desfazer chegada: a dona e a gerência
DO $$
DECLARE r jsonb; h record;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_desfazer_chegada(pg_temp.id('C1'), ' a ');
  PERFORM pg_temp.confere(r ->> 'code' = 'MOTIVO_OBRIGATORIO', 'motivo curto deveria ser recusado, veio ' || r::text);
  r := public.brizu_desfazer_chegada(pg_temp.id('C1'), '  marcado no cliente errado  ');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'ja_desfeita')::boolean IS FALSE,
    'a dona deveria desfazer a chegada de C1, veio ' || r::text);
  r := public.brizu_desfazer_chegada(pg_temp.id('C1'), 'de novo');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'ja_desfeita')::boolean,
    'repetir deveria ser idempotente, veio ' || r::text);
  r := public.brizu_desfazer_chegada(pg_temp.id('C2'), 'atendimento já concluído');
  PERFORM pg_temp.confere(r ->> 'code' = 'ENCERRADO', 'concluído mantém a chegada, veio ' || r::text);
  -- encerrado SEM chegada também é ENCERRADO, nunca "já desfeita"
  r := public.brizu_desfazer_chegada(pg_temp.id('Q6'), 'cancelado sem chegada');
  PERFORM pg_temp.confere(r ->> 'code' = 'ENCERRADO', 'cancelado sem chegada deveria dar ENCERRADO, veio ' || r::text);
  -- authenticated segue sem escrever direto
  BEGIN
    UPDATE public.appointments SET checked_in_at = NULL WHERE id = pg_temp.id('C3');
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: authenticated atualizou appointments direto';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RESET ROLE;
  PERFORM pg_temp.confere(NOT pg_temp.chegou('C1'), 'C1 deveria ficar sem chegada');
  PERFORM pg_temp.confere(pg_temp.chegou('C2'), 'C2 (concluído) deveria manter a chegada');

  -- depois de desfeita, C1 pode virar falta
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_mudar_status_atendimento(pg_temp.id('C1'), 'no_show');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'C1 sem chegada deveria poder virar falta, veio ' || r::text);

  -- a gerente (manager) também desfaz
  PERFORM pg_temp.como(pg_temp.id('gerente'));
  r := public.brizu_desfazer_chegada(pg_temp.id('C3'), 'cliente não veio');
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'a gerente deveria desfazer a chegada de C3, veio ' || r::text);
END $$;

-- ===== loja suspensa recusa
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona_r'));
  r := public.brizu_desfazer_chegada(pg_temp.id('R1'), 'loja em modo leitura');
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'LOJA_SOMENTE_LEITURA', 'loja suspensa deveria recusar, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.chegou('R1'), 'a chegada de R1 deveria ficar');
END $$;

-- ===== QR pelo servidor
DO $$
DECLARE r jsonb; c record;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('Q1', 'ok', false), ('Q3', 'ok', false), ('Q8', 'ok', false),
    ('Q2', 'FORA_DO_HORARIO', false), ('Q0', 'FORA_DO_HORARIO', false), ('Q4', 'FORA_DO_HORARIO', false),
    ('C1', 'EM_FALTA', false),          -- virou falta acima
    ('Q5', 'EM_FALTA', false), ('Q6', 'ENCERRADO', false),
    ('Q7', 'ok', true),                 -- já chegou: ja_feito em qualquer horário
    ('C3', 'FORA_DO_HORARIO', false)    -- chegada desfeita, longe: não registra de novo
  ) AS t(n, esperado, ja_feito) LOOP
    PERFORM pg_temp.servidor();
    r := public.brizu_checkin_por_token(pg_temp.token(c.n));
    RESET ROLE;
    IF c.esperado = 'ok' THEN
      PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'ja_feito')::boolean = c.ja_feito
        AND r ->> 'appointment_id' = pg_temp.id(c.n)::text,
        'QR de ' || c.n || ' deveria registrar (ja_feito=' || c.ja_feito || '), veio ' || r::text);
      PERFORM pg_temp.confere(pg_temp.chegou(c.n), c.n || ' deveria ficar com a chegada');
    ELSE
      PERFORM pg_temp.confere(r ->> 'code' = c.esperado, 'QR de ' || c.n || ' deveria dar ' || c.esperado || ', veio ' || r::text);
    END IF;
  END LOOP;
  FOR c IN SELECT * FROM (VALUES ('Q2'), ('Q0'), ('Q4'), ('C3')) AS t(n) LOOP
    PERFORM pg_temp.confere(NOT pg_temp.chegou(c.n), 'fora do horário, ' || c.n || ' não pode ganhar chegada');
  END LOOP;
  -- Q3 era pendente: a chegada confirma (como sempre)
  PERFORM pg_temp.confere(pg_temp.situacao('Q3') = 'confirmed',
    'Q3 pendente deveria ficar confirmado com a chegada');
END $$;

-- ===== desfazer devolve o status de antes da chegada (20261124001970)
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  -- Q3: pendente -> (QR) confirmado -> desfazer: volta a pendente
  r := public.brizu_desfazer_chegada(pg_temp.id('Q3'), 'chegada marcada por engano');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND r ->> 'status' = 'pending',
    'Q3 deveria voltar a pendente, veio ' || r::text);
  -- Q1: já confirmado antes da chegada -> continua confirmado
  r := public.brizu_desfazer_chegada(pg_temp.id('Q1'), 'chegada marcada por engano');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND r ->> 'status' = 'confirmed',
    'Q1 deveria continuar confirmado, veio ' || r::text);
  -- Q8: pendente -> (QR) confirmado -> status mudou DEPOIS da chegada -> desfazer:
  -- a mudança posterior fica (só volta a pendente se a chegada foi a última)
  PERFORM pg_temp.status_depois('Q8');
  r := public.brizu_desfazer_chegada(pg_temp.id('Q8'), 'chegada marcada por engano');
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND r ->> 'status' = 'confirmed',
    'Q8 (status mudou depois da chegada) deveria continuar confirmado, veio ' || r::text);
  RESET ROLE;
  PERFORM pg_temp.confere(pg_temp.situacao('Q8') = 'confirmed' AND NOT pg_temp.chegou('Q8'),
    'Q8 deveria ficar confirmado e sem chegada');
  PERFORM pg_temp.confere(pg_temp.situacao('Q3') = 'pending' AND NOT pg_temp.chegou('Q3'),
    'Q3 deveria ficar pendente e sem chegada');
  PERFORM pg_temp.confere(pg_temp.situacao('Q1') = 'confirmed' AND NOT pg_temp.chegou('Q1'),
    'Q1 deveria ficar confirmado e sem chegada');
END $$;

RESET SESSION AUTHORIZATION;

-- ===== histórico e quem executa (fora da sessão da API)
DO $$
DECLARE h record;
BEGIN
  -- histórico: quem, motivo e a chegada desfeita; o idempotente não grava outro
  SELECT h2.feito_por, h2.motivo, h2.origem, h2.detalhes INTO h
    FROM public.appointment_status_history h2
   WHERE h2.appointment_id = pg_temp.id('C1') AND h2.evento = 'desfazer_chegada';
  PERFORM pg_temp.confere(h.feito_por = pg_temp.id('dona') AND h.motivo = 'marcado no cliente errado'
    AND h.origem = 'equipe' AND h.detalhes ? 'chegada_desfeita',
    'histórico do desfazer de C1 incompleto: ' || coalesce(row_to_json(h)::text, 'nenhum'));
  PERFORM pg_temp.confere((SELECT count(*) FROM public.appointment_status_history
    WHERE appointment_id = pg_temp.id('C1') AND evento = 'desfazer_chegada') = 1,
    'o desfazer idempotente não pode gravar 2 históricos');
  PERFORM pg_temp.confere((SELECT feito_por FROM public.appointment_status_history
    WHERE appointment_id = pg_temp.id('C3') AND evento = 'desfazer_chegada') = pg_temp.id('gerente'),
    'o histórico de C3 deveria registrar a gerente');
  -- a volta a pendente de Q3 fica no histórico: o desfazer (de -> para) e a
  -- mudança de status com origem 'equipe'
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.appointment_status_history
    WHERE appointment_id = pg_temp.id('Q3') AND evento = 'desfazer_chegada'
      AND de = 'confirmed' AND para = 'pending'),
    'o histórico do desfazer de Q3 deveria ir de confirmado para pendente');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.appointment_status_history
    WHERE appointment_id = pg_temp.id('Q3') AND evento = 'status'
      AND de = 'confirmed' AND para = 'pending' AND origem = 'equipe'),
    'a volta de Q3 a pendente deveria ficar no histórico de status com origem equipe');
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.brizu_desfazer_chegada(uuid, text)', 'EXECUTE'),
    'anon não pode executar brizu_desfazer_chegada');
  PERFORM pg_temp.confere(has_function_privilege('authenticated', 'public.brizu_desfazer_chegada(uuid, text)', 'EXECUTE'),
    'authenticated executa brizu_desfazer_chegada (a função decide quem)');
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.brizu_checkin_por_token(text)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.brizu_checkin_por_token(text)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.brizu_checkin_por_token(text)', 'EXECUTE'),
    'o QR é só do servidor (anon e authenticated sem EXECUTE)');
  RAISE NOTICE 'OK: janela do QR e desfazer chegada';
END $$;

ROLLBACK;
