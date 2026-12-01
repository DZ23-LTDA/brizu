-- Comportamento da função atômica brizu_gravar_evento_google no banco EM VIGOR
-- (correção 11, item 3). O teste TS (tests/integration/gcal-sync.test.ts)
-- só prova como o servidor reage a cada resposta da função; aqui a própria
-- função é executada:
--   - só grava com a conexão do Google CONNECTED e com a MESMA chave usada no
--     envio ('mudou' em qualquer outro caso, sem gravar);
--   - só grava no agendamento daquela loja E daquele profissional
--     ('nao_encontrado' para loja ou profissional trocados);
--   - nunca sobrescreve um ID já gravado ('ja_tem');
--   - grava só no agendamento pedido (o vizinho fica intacto);
--   - só o servidor (service_role) executa; anon e authenticated não.
--
-- Complementa supabase/verificacoes/google-evento-recibo.sql (conexão antiga,
-- desconectando, ok e ja_tem) com loja e profissional trocados, o vizinho e os
-- privilégios. Cria os próprios dados.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_apt uuid;
  v_loja uuid;
  v_prof uuid;
  v_outra_loja constant uuid := gen_random_uuid();
  v_outro_prof uuid;
  v_apt_vizinho uuid;
  v_res text;
  v_gravado text;
  v_chave constant text := 'enc-prova-gravar-evento';
  v_papel text;
BEGIN
  -- Dados PRÓPRIOS (como supabase/verificacoes/google-evento-recibo.sql): só
  -- precisa de uma loja com um serviço; o resto é criado aqui e desfeito no fim.
  SELECT p.id, p.shop_id INTO v_prof, v_loja
    FROM public.shops s
    JOIN public.professionals p ON p.shop_id = s.id
   WHERE EXISTS (SELECT 1 FROM public.services sv WHERE sv.shop_id = s.id)
   ORDER BY s.created_at, p.created_at
   LIMIT 1;
  IF v_prof IS NULL THEN
    RAISE EXCEPTION 'sem loja com profissional e serviço no banco local';
  END IF;
  -- dois agendamentos da prova e um segundo profissional da mesma loja
  -- (gatilhos desligados só aqui: sem fila nem regras de agenda)
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.professionals (shop_id, name)
  VALUES (v_loja, 'Prova gravar evento')
  RETURNING id INTO v_outro_prof;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at)
  SELECT v_loja, v_prof, sv.id, now() + interval '400 days', now() + interval '400 days 30 minutes'
    FROM public.services sv WHERE sv.shop_id = v_loja ORDER BY sv.id LIMIT 1
  RETURNING id INTO v_apt;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at)
  SELECT v_loja, v_prof, sv.id, now() + interval '401 days', now() + interval '401 days 30 minutes'
    FROM public.services sv WHERE sv.shop_id = v_loja ORDER BY sv.id LIMIT 1
  RETURNING id INTO v_apt_vizinho;
  SET LOCAL session_replication_role = origin;

  -- conexões CONNECTED com a chave da prova (as do banco local são trocadas
  -- só dentro desta transação)
  DELETE FROM public.professional_calendar_tokens WHERE professional_id IN (v_prof, v_outro_prof);
  INSERT INTO public.professional_calendar_tokens (professional_id, provider, state, refresh_token_enc)
  VALUES (v_prof, 'google', 'CONNECTED', v_chave),
         (v_outro_prof, 'google', 'CONNECTED', v_chave);

  -- conexão com OUTRA chave (a dona reconectou outra conta no meio): 'mudou'
  v_res := public.brizu_gravar_evento_google(v_apt, v_loja, v_prof, 'enc-de-outra-conta', 'evt-prova');
  SELECT google_event_id INTO v_gravado FROM public.appointments WHERE id = v_apt;
  IF v_res IS DISTINCT FROM 'mudou' OR v_gravado IS NOT NULL THEN
    RAISE EXCEPTION 'chave diferente deveria dar mudou sem gravar: % / %', v_res, v_gravado;
  END IF;

  -- conexão fora de CONNECTED (desconectando): 'mudou', sem gravar
  UPDATE public.professional_calendar_tokens SET state = 'DISCONNECTING'
   WHERE professional_id = v_prof AND provider = 'google';
  v_res := public.brizu_gravar_evento_google(v_apt, v_loja, v_prof, v_chave, 'evt-prova');
  SELECT google_event_id INTO v_gravado FROM public.appointments WHERE id = v_apt;
  IF v_res IS DISTINCT FROM 'mudou' OR v_gravado IS NOT NULL THEN
    RAISE EXCEPTION 'conexão desconectando deveria dar mudou sem gravar: % / %', v_res, v_gravado;
  END IF;
  UPDATE public.professional_calendar_tokens SET state = 'CONNECTED'
   WHERE professional_id = v_prof AND provider = 'google';

  -- loja trocada: 'nao_encontrado', nada gravado (nem no agendamento pedido)
  v_res := public.brizu_gravar_evento_google(v_apt, v_outra_loja, v_prof, v_chave, 'evt-prova');
  SELECT google_event_id INTO v_gravado FROM public.appointments WHERE id = v_apt;
  IF v_res IS DISTINCT FROM 'nao_encontrado' OR v_gravado IS NOT NULL THEN
    RAISE EXCEPTION 'loja trocada deveria dar nao_encontrado sem gravar: % / %', v_res, v_gravado;
  END IF;

  -- profissional trocado (com conexão válida própria): 'nao_encontrado'
  v_res := public.brizu_gravar_evento_google(v_apt, v_loja, v_outro_prof, v_chave, 'evt-prova');
  SELECT google_event_id INTO v_gravado FROM public.appointments WHERE id = v_apt;
  IF v_res IS DISTINCT FROM 'nao_encontrado' OR v_gravado IS NOT NULL THEN
    RAISE EXCEPTION 'profissional trocado deveria dar nao_encontrado sem gravar: % / %', v_res, v_gravado;
  END IF;

  -- tudo certo: 'ok' e o ID fica gravado no agendamento pedido
  v_res := public.brizu_gravar_evento_google(v_apt, v_loja, v_prof, v_chave, 'evt-prova');
  SELECT google_event_id INTO v_gravado FROM public.appointments WHERE id = v_apt;
  IF v_res IS DISTINCT FROM 'ok' OR v_gravado IS DISTINCT FROM 'evt-prova' THEN
    RAISE EXCEPTION 'gravação válida deveria dar ok e gravar o ID: % / %', v_res, v_gravado;
  END IF;

  -- segundo envio (corrida com outro processo): 'ja_tem', o primeiro ID fica
  v_res := public.brizu_gravar_evento_google(v_apt, v_loja, v_prof, v_chave, 'evt-duplicado');
  SELECT google_event_id INTO v_gravado FROM public.appointments WHERE id = v_apt;
  IF v_res IS DISTINCT FROM 'ja_tem' OR v_gravado IS DISTINCT FROM 'evt-prova' THEN
    RAISE EXCEPTION 'segundo envio deveria dar ja_tem sem sobrescrever: % / %', v_res, v_gravado;
  END IF;

  -- o agendamento vizinho (mesma loja, mesmo profissional) ficou intacto: a
  -- gravação vale só para o id pedido
  SELECT google_event_id INTO v_gravado FROM public.appointments WHERE id = v_apt_vizinho;
  IF v_gravado IS NOT NULL THEN
    RAISE EXCEPTION 'agendamento vizinho foi alterado: %', v_gravado;
  END IF;

  -- só o servidor executa
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_papel,
         'public.brizu_gravar_evento_google(uuid, uuid, uuid, text, text)', 'EXECUTE') THEN
      RAISE EXCEPTION '% não pode executar brizu_gravar_evento_google', v_papel;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role',
       'public.brizu_gravar_evento_google(uuid, uuid, uuid, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role deveria executar brizu_gravar_evento_google';
  END IF;

  RAISE NOTICE 'gravação do evento do Google (comportamento) OK';
END $$;

-- execução real como cada papel (não só o catálogo de privilégios)
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM public.brizu_gravar_evento_google(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x', 'y');
  RAISE EXCEPTION 'authenticated conseguiu executar brizu_gravar_evento_google';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$
DECLARE v text;
BEGIN
  v := public.brizu_gravar_evento_google(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x', 'y');
  IF v IS DISTINCT FROM 'mudou' THEN
    RAISE EXCEPTION 'service_role sem conexão deveria receber mudou: %', v;
  END IF;
END $$;
RESET ROLE;

ROLLBACK;
