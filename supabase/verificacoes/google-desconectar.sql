-- Verificação da desconexão do Google (brizu_desconectar_google):
--  * apaga a conexão lida e os períodos ocupados juntos;
--  * reconexão no meio (outra chave): 'mudou' e nada é apagado;
--  * repetir sem conexão só limpa períodos que sobraram.
-- Termina com ERRO se falhar. Desfaz tudo.
BEGIN;
-- SÓ NO BANCO LOCAL: este roteiro grava dados de teste (desfeitos no fim) e
-- pode criar gatilhos temporários; nunca rode em produção. O banco local é
-- marcado só no PC com: CREATE TABLE private.ambiente_local ();
DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;
DO $t$
DECLARE v_prof uuid; r text; n int; t int;
BEGIN
  SELECT p.id INTO v_prof FROM public.shops s JOIN public.professionals p ON p.shop_id=s.id AND p.user_id=s.owner_id LIMIT 1;
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  DELETE FROM public.calendar_busy_blocks WHERE professional_id=v_prof;
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,email)
    VALUES (v_prof,'google','CONNECTED','chave-nova','b@gmail.com');
  INSERT INTO public.calendar_busy_blocks(professional_id,start_time,end_time)
    VALUES (v_prof, now(), now()+interval '1 hour');

  -- desconexão da conta antiga chega depois da reconexão: nada muda
  r := public.brizu_desconectar_google(v_prof, 'chave-antiga', 'a@gmail.com');
  SELECT count(*) INTO t FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  SELECT count(*) INTO n FROM public.calendar_busy_blocks WHERE professional_id=v_prof;
  IF r <> 'mudou' OR t <> 1 OR n <> 1 THEN
    RAISE EXCEPTION 'FALHOU: desconexao antiga devolveu % e deixou % conexoes / % periodos', r, t, n;
  END IF;

  -- desconexão da conexão certa: apaga conexão e períodos juntos
  r := public.brizu_desconectar_google(v_prof, 'chave-nova', 'b@gmail.com');
  SELECT count(*) INTO t FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  SELECT count(*) INTO n FROM public.calendar_busy_blocks WHERE professional_id=v_prof;
  IF r <> 'ok' OR t <> 0 OR n <> 0 THEN
    RAISE EXCEPTION 'FALHOU: desconexao devolveu % e deixou % conexoes / % periodos', r, t, n;
  END IF;

  -- sobrou período (falha antiga): repetir sem conexão limpa
  INSERT INTO public.calendar_busy_blocks(professional_id,start_time,end_time)
    VALUES (v_prof, now(), now()+interval '1 hour');
  r := public.brizu_desconectar_google(v_prof, NULL, NULL);
  SELECT count(*) INTO n FROM public.calendar_busy_blocks WHERE professional_id=v_prof;
  IF r <> 'ok' OR n <> 0 THEN RAISE EXCEPTION 'FALHOU: repetir nao limpou (% / %)', r, n; END IF;

  -- sem conexão lida, mas alguém conectou no meio: a nova fica intacta
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,email)
    VALUES (v_prof,'google','CONNECTED','chave-outra','c@gmail.com');
  r := public.brizu_desconectar_google(v_prof, NULL, NULL);
  SELECT count(*) INTO t FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  IF r <> 'mudou' OR t <> 1 THEN RAISE EXCEPTION 'FALHOU: conexao nova apagada (% / %)', r, t; END IF;
  -- MESMA conta reconectada no meio: a nova não é apagada, mas fica marcada
  -- para reconectar (a revogação no Google também derrubou o acesso dela)
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,email)
    VALUES (v_prof,'google','CONNECTED','chave-mesma-conta-nova','A@Gmail.com');
  r := public.brizu_desconectar_google(v_prof, 'chave-mesma-conta-antiga', 'a@gmail.com');
  IF r <> 'mudou' OR NOT EXISTS (SELECT 1 FROM public.professional_calendar_tokens
       WHERE professional_id=v_prof AND state='TOKEN_EXPIRED') THEN
    RAISE EXCEPTION 'FALHOU: mesma conta reconectada no meio nao pediu reconexao (%)', r;
  END IF;
  -- Reconexão da MESMA conta que reaproveitou a MESMA chave (já revogada):
  -- a conexão não funciona; apagar (desconectado) é o resultado correto.
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,email)
    VALUES (v_prof,'google','CONNECTED','chave-revogada','a@gmail.com');
  r := public.brizu_desconectar_google(v_prof, 'chave-revogada', 'a@gmail.com');
  SELECT count(*) INTO t FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  IF r <> 'ok' OR t <> 0 THEN
    RAISE EXCEPTION 'FALHOU: conexao com chave revogada ficou (% / %)', r, t;
  END IF;
  -- Barreira: marcar DISCONNECTING só na conexão lida; desfazer volta a CONNECTED
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,email)
    VALUES (v_prof,'google','CONNECTED','chave-b','a@gmail.com');
  IF public.brizu_marcar_desconectando_google(v_prof, 'chave-outra') THEN
    RAISE EXCEPTION 'FALHOU: barreira marcou conexao de outra chave';
  END IF;
  -- (em passos separados: SQL não garante a ordem de avaliação de um OR)
  IF NOT public.brizu_marcar_desconectando_google(v_prof, 'chave-b') THEN
    RAISE EXCEPTION 'FALHOU: barreira devolveu falso';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.professional_calendar_tokens WHERE professional_id=v_prof AND state='DISCONNECTING') THEN
    RAISE EXCEPTION 'FALHOU: barreira nao marcou DISCONNECTING';
  END IF;
  PERFORM public.brizu_cancelar_desconexao_google(v_prof, 'chave-b');
  IF NOT EXISTS (SELECT 1 FROM public.professional_calendar_tokens WHERE professional_id=v_prof AND state='CONNECTED') THEN
    RAISE EXCEPTION 'FALHOU: desfazer a barreira nao voltou a CONNECTED';
  END IF;
  -- marcada e revogada: a desconexão apaga normalmente
  PERFORM public.brizu_marcar_desconectando_google(v_prof, 'chave-b');
  r := public.brizu_desconectar_google(v_prof, 'chave-b', 'a@gmail.com');
  SELECT count(*) INTO t FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  IF r <> 'ok' OR t <> 0 THEN RAISE EXCEPTION 'FALHOU: desconexao apos barreira (% / %)', r, t; END IF;
  -- períodos de outra origem (não Google) sobrevivem à desconexão
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  INSERT INTO public.calendar_busy_blocks(professional_id,start_time,end_time,source)
    VALUES (v_prof, now(), now()+interval '1 hour', 'OUTRA'),
           (v_prof, now(), now()+interval '1 hour', 'GOOGLE'),
           (v_prof, now(), now()+interval '2 hours', 'google_sync');
  r := public.brizu_desconectar_google(v_prof, NULL, NULL);
  SELECT count(*) INTO n FROM public.calendar_busy_blocks WHERE professional_id=v_prof AND source='OUTRA';
  SELECT count(*) INTO t FROM public.calendar_busy_blocks WHERE professional_id=v_prof AND source IN ('GOOGLE','google_sync');
  IF r <> 'ok' OR n <> 1 OR t <> 0 THEN
    RAISE EXCEPTION 'FALHOU: outra origem % / google % (%)', n, t, r;
  END IF;
  -- bloqueios que a importação gravou na agenda do Brizu (gcal:) saem; os
  -- bloqueios manuais da dona ficam
  INSERT INTO public.barber_schedule_blocks(shop_id,professional_id,starts_at,ends_at,reason)
    SELECT shop_id, v_prof, now(), now()+interval '1 hour', 'gcal:evt-antigo' FROM public.professionals WHERE id=v_prof;
  INSERT INTO public.barber_schedule_blocks(shop_id,professional_id,starts_at,ends_at,reason)
    SELECT shop_id, v_prof, now(), now()+interval '1 hour', 'folga manual' FROM public.professionals WHERE id=v_prof;
  r := public.brizu_desconectar_google(v_prof, NULL, NULL);
  SELECT count(*) INTO n FROM public.barber_schedule_blocks WHERE professional_id=v_prof AND reason LIKE 'gcal:%';
  SELECT count(*) INTO t FROM public.barber_schedule_blocks WHERE professional_id=v_prof AND reason='folga manual';
  IF r <> 'ok' OR n <> 0 OR t <> 1 THEN
    RAISE EXCEPTION 'FALHOU: bloqueios importados % / manuais % (%)', n, t, r;
  END IF;
  RAISE NOTICE 'desconectar: certa apaga tudo junto; antiga e reconexao no meio nao apagam; repetir limpa';
END $t$;
ROLLBACK;
