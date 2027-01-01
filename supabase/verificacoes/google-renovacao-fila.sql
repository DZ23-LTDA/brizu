-- Verificação da fila de renovação dos canais do Google Agenda
-- (migração 20261124001330). Roda tudo numa transação e desfaz no fim.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/verificacoes/google-renovacao-fila.sql
--
-- Termina com ERRO se alguma regra falhar. Usa uma conexão existente e
-- DESFAZ tudo no fim (ROLLBACK): rode o arquivo inteiro, nunca só o bloco DO,
-- e de preferência num banco de teste/homologação (a transação segura as
-- linhas reservadas enquanto roda).
BEGIN;

DO $$
DECLARE
  v_prof uuid;
  v_r1 uuid;
  v_r2 uuid;
  v_n integer;
  v_pend boolean;
  v_apos timestamptz;
  v_t1 text;
  v_shop uuid;
  v_bloco uuid;
  v_cx text;
  v_canal text;
BEGIN
  SELECT id INTO v_prof FROM public.professionals LIMIT 1;
  IF v_prof IS NULL THEN
    RAISE EXCEPTION 'sem profissional no banco: a verificação não pode exercer a fila';
  END IF;
  INSERT INTO public.professional_calendar_tokens (professional_id, provider, state, gcal_expiration)
  VALUES (v_prof, 'google', 'CONNECTED', now() + interval '1 hour')
  ON CONFLICT (professional_id, provider) DO UPDATE
    SET state = 'CONNECTED', gcal_expiration = now() + interval '1 hour',
        gcal_renovar_apos = NULL, gcal_renovacao_reserva = NULL, gcal_reler_pendente = false;

  -- 1) reserva pega a conexão que vence e já marca a releitura pendente
  SELECT reserva INTO v_r1 FROM public.brizu_reservar_renovacao_google(now() + interval '48 hours', 50)
   WHERE professional_id = v_prof;
  IF v_r1 IS NULL THEN RAISE EXCEPTION 'reserva 1 nao pegou a conexao'; END IF;
  SELECT gcal_reler_pendente INTO v_pend FROM public.professional_calendar_tokens
   WHERE professional_id = v_prof AND provider = 'google';
  IF NOT v_pend THEN RAISE EXCEPTION 'pendencia de releitura nao marcada na reserva'; END IF;

  -- 2) reservada não é pega de novo
  SELECT count(*) INTO v_n FROM public.brizu_reservar_renovacao_google(now() + interval '48 hours', 50)
   WHERE professional_id = v_prof;
  IF v_n <> 0 THEN RAISE EXCEPTION 'conexao reservada foi pega duas vezes'; END IF;

  -- 3) reserva vencida: outra execução reserva; a liberação ATRASADA da
  --    primeira não mexe na reserva nova
  UPDATE public.professional_calendar_tokens SET gcal_renovar_apos = now() - interval '1 second'
   WHERE professional_id = v_prof AND provider = 'google';
  SELECT reserva INTO v_r2 FROM public.brizu_reservar_renovacao_google(now() + interval '48 hours', 50)
   WHERE professional_id = v_prof;
  IF v_r2 IS NULL OR v_r2 = v_r1 THEN RAISE EXCEPTION 'reserva 2 invalida'; END IF;
  PERFORM public.brizu_liberar_renovacao_google(v_prof, v_r1, 21600, false);
  SELECT gcal_renovar_apos, gcal_reler_pendente INTO v_apos, v_pend FROM public.professional_calendar_tokens
   WHERE professional_id = v_prof AND provider = 'google' AND gcal_renovacao_reserva = v_r2;
  IF v_apos IS NULL OR v_apos > now() + interval '20 minutes' OR NOT v_pend THEN
    RAISE EXCEPTION 'liberacao atrasada alterou a reserva de outra execucao';
  END IF;

  -- 4) dona da reserva com falha: espera 6 h e mantém a pendência
  PERFORM public.brizu_liberar_renovacao_google(v_prof, v_r2, 21600, NULL);
  SELECT gcal_renovar_apos, gcal_reler_pendente INTO v_apos, v_pend FROM public.professional_calendar_tokens
   WHERE professional_id = v_prof AND provider = 'google';
  IF v_apos < now() + interval '5 hours' OR NOT v_pend THEN
    RAISE EXCEPTION 'falha nao deu espera de 6 h com pendencia';
  END IF;

  -- 5) trava da releitura: uma por vez; quem chega no meio deixa pedido; sem
  --    repetir, o pedido vira releitura pendente; trava alheia não solta
  UPDATE public.professional_calendar_tokens
     SET gcal_releitura_id = NULL, gcal_releitura_ate = NULL, gcal_reler_pendente = false
   WHERE professional_id = v_prof AND provider = 'google';
  v_t1 := public.brizu_iniciar_releitura_google(v_prof, 60);
  IF v_t1 IN ('ocupada', 'sem_conexao') THEN RAISE EXCEPTION 'trava da releitura nao obtida'; END IF;
  IF public.brizu_iniciar_releitura_google(v_prof, 60) <> 'ocupada' THEN
    RAISE EXCEPTION 'segunda releitura simultanea foi permitida';
  END IF;
  IF public.brizu_terminar_releitura_google(v_prof, gen_random_uuid(), false) IS NOT NULL THEN
    RAISE EXCEPTION 'trava alheia foi solta';
  END IF;
  IF public.brizu_terminar_releitura_google(v_prof, v_t1::uuid, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'pedido feito no meio nao foi informado';
  END IF;
  SELECT gcal_reler_pendente INTO v_pend FROM public.professional_calendar_tokens
   WHERE professional_id = v_prof AND provider = 'google';
  IF NOT v_pend THEN RAISE EXCEPTION 'pedido feito com a trava ocupada nao virou pendencia'; END IF;
  -- 6) releitura OK sem pedido no meio consome a pendência; manter trava
  --    alheia devolve false
  v_t1 := public.brizu_iniciar_releitura_google(v_prof, 60);
  IF public.brizu_manter_releitura_google(v_prof, gen_random_uuid(), 60) THEN
    RAISE EXCEPTION 'trava alheia foi mantida';
  END IF;
  IF NOT public.brizu_manter_releitura_google(v_prof, v_t1::uuid, 60) THEN
    RAISE EXCEPTION 'dona da trava nao conseguiu manter';
  END IF;
  IF public.brizu_terminar_releitura_google(v_prof, v_t1::uuid, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'pedido inexistente informado';
  END IF;
  SELECT gcal_reler_pendente INTO v_pend FROM public.professional_calendar_tokens
   WHERE professional_id = v_prof AND provider = 'google';
  IF v_pend THEN RAISE EXCEPTION 'releitura OK nao consumiu a pendencia'; END IF;

  -- 7) releitura que começou ANTES de uma pendência nova não a consome
  UPDATE public.professional_calendar_tokens
     SET gcal_renovar_apos = NULL, gcal_renovacao_reserva = NULL, gcal_reler_pendente = false,
         gcal_reler_pendente_desde = NULL, gcal_expiration = now() + interval '1 hour'
   WHERE professional_id = v_prof AND provider = 'google';
  v_t1 := public.brizu_iniciar_releitura_google(v_prof, 60);
  PERFORM pg_sleep(0.01);
  -- a rotina reserva no meio (troca de canal) e marca a pendência
  SELECT reserva INTO v_r1 FROM public.brizu_reservar_renovacao_google(now() + interval '48 hours', 50)
   WHERE professional_id = v_prof;
  IF v_r1 IS NULL THEN RAISE EXCEPTION 'reserva do passo 7 nao pegou a conexao'; END IF;
  IF public.brizu_terminar_releitura_google(v_prof, v_t1::uuid, true) IS NOT TRUE THEN
    RAISE EXCEPTION 'termino nao avisou que resta releitura (pendencia mais nova)';
  END IF;
  SELECT gcal_reler_pendente INTO v_pend FROM public.professional_calendar_tokens
   WHERE professional_id = v_prof AND provider = 'google';
  IF NOT v_pend THEN
    RAISE EXCEPTION 'releitura antiga consumiu pendencia criada depois dela';
  END IF;
  -- e a marcação depois da troca: releitura iniciada antes dela também não consome
  PERFORM public.brizu_liberar_renovacao_google(v_prof, v_r1, 0, NULL);
  UPDATE public.professional_calendar_tokens SET gcal_reler_pendente = false, gcal_reler_pendente_desde = NULL
   WHERE professional_id = v_prof AND provider = 'google';
  v_t1 := public.brizu_iniciar_releitura_google(v_prof, 60);
  PERFORM pg_sleep(0.01);
  -- troca de canal no meio da releitura (gravação atômica do canal + pendência)
  SELECT refresh_token_enc, gcal_channel_id INTO v_cx, v_canal FROM public.professional_calendar_tokens
   WHERE professional_id = v_prof AND provider = 'google';
  IF public.brizu_gravar_canal_google(v_prof, v_cx, 'canal-que-nao-e-o-lido', 'dz23-x', 'r', now() + interval '7 days') IS NOT NULL THEN
    RAISE EXCEPTION 'canal gravado sem ser o lido (CAS)';
  END IF;
  IF public.brizu_gravar_canal_google(v_prof, v_cx, v_canal, 'dz23-verificacao', 'r', now() + interval '7 days') IS DISTINCT FROM v_prof THEN
    RAISE EXCEPTION 'canal nao gravado na conexao lida';
  END IF;
  IF public.brizu_terminar_releitura_google(v_prof, v_t1::uuid, true) IS NOT TRUE THEN
    RAISE EXCEPTION 'termino nao avisou a pendencia gravada junto com o canal novo';
  END IF;
  SELECT gcal_reler_pendente INTO v_pend FROM public.professional_calendar_tokens
   WHERE professional_id = v_prof AND provider = 'google';
  IF NOT v_pend THEN RAISE EXCEPTION 'pendencia da troca foi consumida'; END IF;

  -- 8) releitura que FALHOU deixa pendência durável (qualquer chamador)
  UPDATE public.professional_calendar_tokens
     SET gcal_reler_pendente = false, gcal_reler_pendente_desde = NULL,
         gcal_releitura_id = NULL, gcal_releitura_ate = NULL
   WHERE professional_id = v_prof AND provider = 'google';
  v_t1 := public.brizu_iniciar_releitura_google(v_prof, 60);
  PERFORM public.brizu_terminar_releitura_google(v_prof, v_t1::uuid, false);
  SELECT gcal_reler_pendente INTO v_pend FROM public.professional_calendar_tokens
   WHERE professional_id = v_prof AND provider = 'google';
  IF NOT v_pend THEN RAISE EXCEPTION 'releitura que falhou nao deixou pendencia'; END IF;

  -- 9) releitura que começou e não terminou (processo caiu): pendência fica
  UPDATE public.professional_calendar_tokens
     SET gcal_reler_pendente = false, gcal_reler_pendente_desde = NULL,
         gcal_releitura_id = NULL, gcal_releitura_ate = NULL
   WHERE professional_id = v_prof AND provider = 'google';
  v_t1 := public.brizu_iniciar_releitura_google(v_prof, 60);
  SELECT gcal_reler_pendente INTO v_pend FROM public.professional_calendar_tokens
   WHERE professional_id = v_prof AND provider = 'google';
  IF NOT v_pend THEN RAISE EXCEPTION 'releitura iniciada nao marcou a pendencia'; END IF;

  -- 10) fencing: com trava alheia nada é gravado nem removido; com a trava
  --     da releitura grava e remove
  SELECT shop_id INTO v_shop FROM public.professionals WHERE id = v_prof;
  UPDATE public.professional_calendar_tokens SET gcal_releitura_id = NULL, gcal_releitura_ate = NULL
   WHERE professional_id = v_prof AND provider = 'google';
  v_t1 := public.brizu_iniciar_releitura_google(v_prof, 60);
  v_bloco := gen_random_uuid();
  BEGIN
    PERFORM public.brizu_aplicar_bloqueio_google(v_prof, gen_random_uuid(), v_bloco, v_shop,
      now() + interval '1 day', now() + interval '1 day 1 hour', 't', 'gcal:verificacao', false);
    RAISE EXCEPTION 'bloqueio gravado com trava alheia';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'calendar_trava_perdida' THEN RAISE; END IF;
  END;
  IF EXISTS (SELECT 1 FROM public.barber_schedule_blocks WHERE id = v_bloco) THEN
    RAISE EXCEPTION 'bloqueio existe apesar da trava alheia';
  END IF;
  IF public.brizu_aplicar_bloqueio_google(v_prof, v_t1::uuid, v_bloco, v_shop,
       now() + interval '1 day', now() + interval '1 day 1 hour', 't', 'gcal:verificacao', false)
     IS DISTINCT FROM v_bloco THEN
    RAISE EXCEPTION 'bloqueio nao gravado com a trava da releitura';
  END IF;
  BEGIN
    PERFORM public.brizu_remover_bloqueios_google(v_prof, gen_random_uuid(), v_shop, ARRAY[v_bloco],
      now() - interval '7 days', now() + interval '60 days');
    RAISE EXCEPTION 'remocao aceita com trava alheia';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'calendar_trava_perdida' THEN RAISE; END IF;
  END;
  IF public.brizu_remover_bloqueios_google(v_prof, v_t1::uuid, v_shop, ARRAY[v_bloco],
       now() - interval '7 days', now() + interval '60 days') <> ARRAY[v_bloco] THEN
    RAISE EXCEPTION 'remocao com a trava da releitura falhou';
  END IF;
  -- trava vencida também não grava
  UPDATE public.professional_calendar_tokens SET gcal_releitura_ate = now() - interval '1 second'
   WHERE professional_id = v_prof AND provider = 'google';
  BEGIN
    PERFORM public.brizu_aplicar_bloqueio_google(v_prof, v_t1::uuid, v_bloco, v_shop,
      now() + interval '1 day', now() + interval '1 day 1 hour', 't', 'gcal:verificacao', false);
    RAISE EXCEPTION 'bloqueio gravado com trava vencida';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'calendar_trava_perdida' THEN RAISE; END IF;
  END;

  IF public.brizu_iniciar_releitura_google(gen_random_uuid(), 60) <> 'sem_conexao' THEN
    RAISE EXCEPTION 'profissional sem conexao nao reconhecido';
  END IF;

  RAISE NOTICE 'fila de renovacao do Google OK';
END $$;

ROLLBACK;
