-- Fila de renovação dos canais do Google Agenda no banco EM VIGOR (correção
-- 11, item 3: substitui as conferências de TEXTO da migração em
-- tests/unit/google-agenda-renovar.test.ts). Complementa
-- supabase/verificacoes/google-renovacao-fila.sql (reserva única, reserva
-- vencida, espera de 6 h, travas da releitura e fencing). Aqui:
--   - prioridade: canal vencendo (ou sem canal) SEMPRE antes da releitura
--     só pendente; entre os canais, quem vence antes; conexão em dia fica fora;
--   - `_so_canal`: só quem precisa de canal novo;
--   - quem está esperando (renovar_apos no futuro) ou desconectado fica fora;
--   - limite mínimo de 1;
--   - a reserva marca a releitura pendente de quem troca de canal;
--   - liberar: só a MESMA reserva; espera 0 volta já; teto de 1 dia;
--     `_reler_pendente` nulo mantém o valor;
--   - a reserva segura a conexão por 15 minutos;
--   - a função em vigor reserva com FOR UPDATE SKIP LOCKED (duas execuções
--     ao mesmo tempo não esperam nem pegam a mesma conexão);
--   - brizu_agendar_renovacao_google agenda a rotina de hora em hora (minuto
--     15) chamando a rota com o segredo do Vault;
--   - só o servidor (service_role) executa as funções da fila, do agendamento,
--     da releitura e da troca de canal.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_loja uuid;
  p_sem_canal uuid;
  p_vence uuid;
  p_vence_depois uuid;
  p_pendente uuid;
  p_em_dia uuid;
  p_esperando uuid;
  p_desconectado uuid;
  v_vence constant timestamptz := now() + interval '48 hours';
  v_ordem uuid[];
  v_canal boolean[];
  r record;
  v_fn text;
  v_papel text;
  v_cmd text;
  i integer;
  v_todos_canal boolean;
  v_dona constant uuid := gen_random_uuid();
BEGIN
  -- Loja PRÓPRIA, criada aqui e desfeita no fim (serve também para o banco
  -- descartável do CI, que começa vazio)
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  VALUES (v_dona, 'prova-renovacao-google-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova renovação Google', 'prova-renovacao-google-' || replace(v_dona::text, '-', ''))
  RETURNING id INTO v_loja;
  SET LOCAL session_replication_role = origin;
  -- as conexões que já existem no banco local esperam (só nesta transação)
  UPDATE public.professional_calendar_tokens
     SET gcal_renovar_apos = now() + interval '30 days'
   WHERE provider = 'google';

  -- profissionais e conexões próprios (gatilhos desligados só aqui)
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Prova renovação 1') RETURNING id INTO p_sem_canal;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Prova renovação 2') RETURNING id INTO p_vence;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Prova renovação 7') RETURNING id INTO p_vence_depois;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Prova renovação 3') RETURNING id INTO p_pendente;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Prova renovação 4') RETURNING id INTO p_em_dia;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Prova renovação 5') RETURNING id INTO p_esperando;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Prova renovação 6') RETURNING id INTO p_desconectado;
  INSERT INTO public.professional_calendar_tokens
    (professional_id, provider, state, gcal_expiration, gcal_reler_pendente, gcal_renovar_apos)
  VALUES
    (p_sem_canal,     'google', 'CONNECTED',    NULL,                          false, NULL),
    (p_vence_depois,  'google', 'CONNECTED',    now() + interval '20 hours',   false, NULL),
    (p_vence,         'google', 'CONNECTED',    now() + interval '10 hours',   false, NULL),
    (p_pendente,      'google', 'CONNECTED',    now() + interval '6 days',     true,  NULL),
    (p_em_dia,        'google', 'CONNECTED',    now() + interval '6 days',     false, NULL),
    (p_esperando,     'google', 'CONNECTED',    now() + interval '1 hour',     true,  now() + interval '1 hour'),
    (p_desconectado,  'google', 'DISCONNECTED', now() + interval '1 hour',     true,  NULL);
  SET LOCAL session_replication_role = origin;

  -- prioridade com o estado inicial (só a pendente tem releitura marcada):
  -- o canal sem aviso vem ANTES da releitura pendente
  SELECT professional_id, precisa_canal, reserva INTO r
    FROM public.brizu_reservar_renovacao_google(v_vence, 1, false);
  IF r.professional_id IS DISTINCT FROM p_sem_canal OR NOT r.precisa_canal THEN
    RAISE EXCEPTION 'o canal sem aviso deveria vir antes da releitura pendente: %', row_to_json(r);
  END IF;
  PERFORM public.brizu_liberar_renovacao_google(p_sem_canal, r.reserva, 0, NULL);

  -- só canal (sem folga): a releitura só pendente fica de fora (a ordem do
  -- retorno não é garantida: compara o conjunto)
  SELECT array_agg(professional_id ORDER BY professional_id), bool_and(precisa_canal)
    INTO v_ordem, v_todos_canal
    FROM public.brizu_reservar_renovacao_google(v_vence, 10, true);
  IF v_ordem IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[p_sem_canal, p_vence, p_vence_depois]) x)
     OR NOT v_todos_canal THEN
    RAISE EXCEPTION 'só canal deveria trazer só o sem canal e o que vence: %', v_ordem;
  END IF;
  -- reservou: marca a releitura pendente de quem troca de canal
  IF EXISTS (SELECT 1 FROM public.professional_calendar_tokens
              WHERE professional_id IN (p_sem_canal, p_vence, p_vence_depois)
                AND (NOT gcal_reler_pendente OR gcal_renovacao_reserva IS NULL
                     OR gcal_renovar_apos IS DISTINCT FROM now() + interval '15 minutes')) THEN
    RAISE EXCEPTION 'a reserva deveria marcar a releitura pendente e segurar a conexão por 15 minutos';
  END IF;

  -- soltar com espera 0: volta já (e mantém a pendência com _reler_pendente nulo)
  FOR r IN SELECT professional_id, gcal_renovacao_reserva FROM public.professional_calendar_tokens
            WHERE professional_id IN (p_sem_canal, p_vence, p_vence_depois) LOOP
    PERFORM public.brizu_liberar_renovacao_google(r.professional_id, r.gcal_renovacao_reserva, 0, NULL);
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.professional_calendar_tokens
              WHERE professional_id IN (p_sem_canal, p_vence, p_vence_depois)
                AND (gcal_renovar_apos IS NOT NULL OR gcal_renovacao_reserva IS NOT NULL
                     OR NOT gcal_reler_pendente)) THEN
    RAISE EXCEPTION 'liberar com espera 0 deveria voltar já, sem reserva e com a pendência mantida';
  END IF;

  -- com folga, reservando de UM em um: a prioridade decide quem o limite
  -- pega — sem canal, depois o que vence antes, depois a releitura pendente;
  -- em dia, esperando e desconectado nunca
  v_ordem := ARRAY[]::uuid[];
  v_canal := ARRAY[]::boolean[];
  FOR i IN 1..5 LOOP
    SELECT professional_id, precisa_canal INTO r
      FROM public.brizu_reservar_renovacao_google(v_vence, 1, false);
    EXIT WHEN NOT FOUND;
    v_ordem := v_ordem || r.professional_id;
    v_canal := v_canal || r.precisa_canal;
  END LOOP;
  IF v_ordem IS DISTINCT FROM ARRAY[p_sem_canal, p_vence, p_vence_depois, p_pendente]
     OR v_canal IS DISTINCT FROM ARRAY[true, true, true, false] THEN
    RAISE EXCEPTION 'prioridade deveria ser sem canal, vence antes, vence depois, pendente (e nada mais): % %',
      v_ordem, v_canal;
  END IF;

  -- liberar: só a MESMA reserva; teto de 1 dia; _reler_pendente false limpa
  SELECT * INTO r FROM public.professional_calendar_tokens WHERE professional_id = p_pendente;
  PERFORM public.brizu_liberar_renovacao_google(p_pendente, gen_random_uuid(), 0, false);
  IF (SELECT gcal_renovacao_reserva FROM public.professional_calendar_tokens
       WHERE professional_id = p_pendente) IS DISTINCT FROM r.gcal_renovacao_reserva THEN
    RAISE EXCEPTION 'liberar com outra reserva mexeu na conexão';
  END IF;
  PERFORM public.brizu_liberar_renovacao_google(p_pendente, r.gcal_renovacao_reserva, 999999, false);
  SELECT * INTO r FROM public.professional_calendar_tokens WHERE professional_id = p_pendente;
  IF r.gcal_renovacao_reserva IS NOT NULL OR r.gcal_reler_pendente
     OR r.gcal_renovar_apos IS DISTINCT FROM now() + interval '1 day' THEN
    RAISE EXCEPTION 'liberar deveria soltar, limpar a pendência e esperar no máximo 1 dia: %', row_to_json(r);
  END IF;

  -- limite mínimo de 1 (pedido 0)
  UPDATE public.professional_calendar_tokens
     SET gcal_renovar_apos = NULL, gcal_renovacao_reserva = NULL
   WHERE professional_id IN (p_sem_canal, p_vence, p_vence_depois);
  IF (SELECT count(*) FROM public.brizu_reservar_renovacao_google(v_vence, 0, false)) <> 1 THEN
    RAISE EXCEPTION 'limite 0 deveria reservar uma conexão';
  END IF;

  -- a função EM VIGOR reserva sem esperar nem repetir a linha de outra
  -- execução (a corrida em si precisa de duas conexões confirmadas)
  IF pg_get_functiondef('public.brizu_reservar_renovacao_google(timestamptz, integer, boolean)'::regprocedure)
     NOT ILIKE '%FOR UPDATE SKIP LOCKED%' THEN
    RAISE EXCEPTION 'a reserva em vigor deveria usar FOR UPDATE SKIP LOCKED';
  END IF;

  -- a rotina: agendada de hora em hora (minuto 15) chamando a rota com o
  -- segredo do Vault (lido na hora; nenhum valor fica no comando)
  -- Sem pg_cron/pg_net ou sem os segredos no Vault (ex.: banco descartável do
  -- CI, sem configuração), o contrato é NÃO agendar e devolver false.
  IF NOT (EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
          AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
          AND EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET')
          AND EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL')) THEN
    -- a chamada não cria nem altera rotina nenhuma (falte o que faltar); um
    -- job agendado ANTES fica como estava (a função não o remove)
    IF to_regclass('cron.job') IS NOT NULL THEN
      SELECT md5(coalesce(jsonb_agg(to_jsonb(j) ORDER BY j.jobid)::text, ''))
        INTO v_cmd FROM cron.job j;
    END IF;
    IF public.brizu_agendar_renovacao_google() THEN
      RAISE EXCEPTION 'sem pg_cron/pg_net ou sem os segredos, agendar deveria devolver false';
    END IF;
    IF to_regclass('cron.job') IS NOT NULL
       AND v_cmd IS DISTINCT FROM (SELECT md5(coalesce(jsonb_agg(to_jsonb(j) ORDER BY j.jobid)::text, '')) FROM cron.job j) THEN
      RAISE EXCEPTION 'sem a configuração completa, agendar não pode criar nem alterar rotinas';
    END IF;
    RAISE NOTICE 'agendamento: banco sem configuração do Vault; conferido só o "não agenda"';
  ELSE
  IF NOT public.brizu_agendar_renovacao_google() THEN
    RAISE EXCEPTION 'agendar deveria dar certo com pg_cron, pg_net e os segredos do Vault';
  END IF;
  SELECT * INTO r FROM cron.job WHERE jobname = 'brizu-renovar-canais-google';
  IF NOT FOUND OR r.schedule <> '15 * * * *' OR NOT r.active THEN
    RAISE EXCEPTION 'a rotina de renovação deveria ficar ativa, agendada às :15';
  END IF;
  -- o comando EM VIGOR (espaços normalizados): POST na rota montada a partir de
  -- BARBER_HOOK_BASE_URL, com Authorization "Bearer " || CRON_SECRET, os dois
  -- lidos do Vault NA HORA (nenhum valor fica gravado no comando). O net.http_post
  -- não pode ser trocado por quem roda a prova (não é dono), então a chamada em si
  -- é conferida pela sua forma.
  -- o comando INTEIRO, normalizado, tem de ser exatamente esta única chamada
  -- (nada antes, nada depois, nenhuma segunda instrução)
  v_cmd := btrim(regexp_replace(r.command, '\s+', ' ', 'g'));
  IF v_cmd IS DISTINCT FROM
     'SELECT net.http_post( url := rtrim(( SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = ''BARBER_HOOK_BASE_URL'' LIMIT 1 ), ''/'') || ''/api/public/hooks/google-agenda-renovar'', headers := jsonb_build_object( ''Content-Type'', ''application/json'', ''Authorization'', ''Bearer '' || ( SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = ''CRON_SECRET'' LIMIT 1 ) ), body := ''{}''::jsonb, timeout_milliseconds := 300000 );' THEN
    RAISE EXCEPTION 'o comando da rotina deveria ser só o POST autenticado na rota com os segredos do Vault';
  END IF;
  -- a normalização acima também comprime espaços DENTRO dos literais: os dois
  -- literais que a rota compara são conferidos no comando bruto
  IF position('''Bearer '' || (' IN r.command) = 0
     OR position('''/api/public/hooks/google-agenda-renovar''' IN r.command) = 0 THEN
    RAISE EXCEPTION 'o comando da rotina deveria ter o esquema Bearer e a rota exatos';
  END IF;
  -- agendar de novo não duplica
  PERFORM public.brizu_agendar_renovacao_google();
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'brizu-renovar-canais-google') <> 1 THEN
    RAISE EXCEPTION 'agendar duas vezes não pode duplicar a rotina';
  END IF;
  -- falta UM segredo (apagado só neste sub-bloco, desfeito no fim dele): devolve
  -- false e não cria nem altera rotina nenhuma (a que já existe fica como está)
  FOREACH v_fn IN ARRAY ARRAY['BARBER_HOOK_BASE_URL', 'CRON_SECRET'] LOOP
    BEGIN
      DELETE FROM vault.secrets WHERE name = v_fn;
      SELECT md5(coalesce(jsonb_agg(to_jsonb(j) ORDER BY j.jobid)::text, ''))
        INTO v_cmd FROM cron.job j;
      IF public.brizu_agendar_renovacao_google() THEN
        RAISE EXCEPTION 'sem o segredo %, agendar deveria devolver false', v_fn;
      END IF;
      IF v_cmd IS DISTINCT FROM (SELECT md5(coalesce(jsonb_agg(to_jsonb(j) ORDER BY j.jobid)::text, '')) FROM cron.job j) THEN
        RAISE EXCEPTION 'sem o segredo %, agendar não pode criar nem alterar rotinas', v_fn;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'BRZ01';  -- desfaz o DELETE do segredo
    EXCEPTION WHEN SQLSTATE 'BRZ01' THEN
      NULL;
    END;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL') THEN
    RAISE EXCEPTION 'o sub-bloco deveria ter devolvido os segredos';
  END IF;
  END IF;

  -- só o servidor executa
  FOREACH v_fn IN ARRAY ARRAY[
    'public.brizu_reservar_renovacao_google(timestamptz, integer, boolean)',
    'public.brizu_liberar_renovacao_google(uuid, uuid, integer, boolean)',
    'public.brizu_agendar_renovacao_google()',
    -- as da releitura e da troca de canal, chamadas pela mesma rotina
    'public.brizu_iniciar_releitura_google(uuid, integer)',
    'public.brizu_manter_releitura_google(uuid, uuid, integer)',
    'public.brizu_terminar_releitura_google(uuid, uuid, boolean)',
    'public.brizu_gravar_canal_google(uuid, text, text, text, text, timestamptz)',
    'public.brizu_aplicar_bloqueio_google(uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, text, boolean)',
    'public.brizu_remover_bloqueios_google(uuid, uuid, uuid, uuid[], timestamptz, timestamptz)'
  ] LOOP
    FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(v_papel, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '% não pode executar %', v_papel, v_fn;
      END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role deveria executar %', v_fn;
    END IF;
  END LOOP;

  RAISE NOTICE 'fila de renovação do Google Agenda (comportamento) OK';
END $$;

ROLLBACK;

-- Limpeza: nada do que a prova criou pode ter ficado (roda fora da transação).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'prova-renovacao-google-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE slug LIKE 'prova-renovacao-google-%')
     OR EXISTS (SELECT 1 FROM public.professionals WHERE name LIKE 'Prova renovação%') THEN
    RAISE EXCEPTION 'a prova da fila de renovação deixou dados para trás';
  END IF;
END $$;
