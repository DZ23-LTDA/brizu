-- Verificação:
--  (a) recusa PERMANENTE (403) na reconciliação, com vínculo reservado e sem
--      contato, NÃO volta sozinha mesmo dias depois (sem prazo);
--  (b) gatilho perdido há 5 dias: a rodada rápida (2 dias) não vê, a
--      varredura diária completa põe na fila.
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
DECLARE v_shop uuid; v_prof uuid; c1 uuid; c2 uuid; e uuid; n int;
  ha5d timestamptz := now() - interval '5 days';
BEGIN
  SELECT s.id, p.id INTO v_shop, v_prof FROM public.shops s JOIN public.professionals p ON p.shop_id=s.id AND p.user_id=s.owner_id LIMIT 1;
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,scope,email)
  VALUES (v_prof,'google','CONNECTED','x','openid https://www.googleapis.com/auth/contacts','a@gmail.com');
  UPDATE public.professional_calendar_tokens SET contatos_importados_em = now() WHERE professional_id=v_prof;

  SET LOCAL session_replication_role = replica;  -- datar sem gatilhos
  INSERT INTO public.clients(shop_id,name,phone,created_at,updated_at)
    VALUES (v_shop,'Recusa na reconciliacao','11912348001',ha5d,ha5d) RETURNING id INTO c1;
  INSERT INTO public.client_google_contacts(client_id,shop_id,professional_id,conta_google,reservado_em)
    VALUES (c1,v_shop,v_prof,'a@gmail.com',ha5d + interval '1 minute');
  INSERT INTO public.domain_events(tenant_id,aggregate_type,aggregate_id,event_type,payload)
    VALUES (v_shop,'client',c1,'CLIENT_UPSERTED','{}') RETURNING id INTO e;
  INSERT INTO public.outbox_events(tenant_id,event_id,event_type,aggregate_id,channel,status,last_error,created_at,payload)
    VALUES (v_shop,e,'CLIENT_UPSERTED',c1,'google_contacts','DEAD_LETTER','google_contacts_proibido_403:listar',ha5d,'{}');
  INSERT INTO public.clients(shop_id,name,phone,created_at,updated_at)
    VALUES (v_shop,'Gatilho perdido ha 5 dias','11912348002',ha5d,ha5d) RETURNING id INTO c2;
  SET LOCAL session_replication_role = origin;

  PERFORM public.brizu_importar_contatos_pendentes(false);
  PERFORM public.brizu_importar_contatos_pendentes(true);
  SELECT count(*) INTO n FROM public.outbox_events WHERE aggregate_id=c1 AND status IN ('PENDING','PROCESSING');
  IF n <> 0 THEN RAISE EXCEPTION 'FALHOU: recusa 403 na reconciliacao voltou (%)', n; END IF;
  RAISE NOTICE 'recusa permanente na reconciliacao, 5 dias depois: nao volta';

  DELETE FROM public.outbox_events WHERE aggregate_id=c2;
  PERFORM public.brizu_importar_contatos_pendentes(false);
  SELECT count(*) INTO n FROM public.outbox_events WHERE aggregate_id=c2 AND status='PENDING';
  IF n <> 0 THEN RAISE EXCEPTION 'FALHOU: rodada rapida pegou cliente de 5 dias (%)', n; END IF;
  PERFORM public.brizu_importar_contatos_pendentes(true);
  SELECT count(*) INTO n FROM public.outbox_events WHERE aggregate_id=c2 AND status='PENDING';
  IF n <> 1 THEN RAISE EXCEPTION 'FALHOU: varredura completa nao repos o gatilho perdido (%)', n; END IF;
  RAISE NOTICE 'gatilho perdido ha 5 dias: a varredura diaria repoe';

  -- desconexão presa (processo caiu no meio) volta a CONNECTED depois de 10 min
  SET LOCAL session_replication_role = replica;
  UPDATE public.professional_calendar_tokens
     SET state = 'DISCONNECTING', updated_at = now() - interval '20 minutes'
   WHERE professional_id = v_prof;
  SET LOCAL session_replication_role = origin;
  PERFORM public.brizu_importar_contatos_pendentes(false);
  IF NOT EXISTS (SELECT 1 FROM public.professional_calendar_tokens WHERE professional_id=v_prof AND state='CONNECTED') THEN
    RAISE EXCEPTION 'FALHOU: desconexao presa nao voltou a CONNECTED';
  END IF;
  RAISE NOTICE 'desconexao presa ha 20 min: voltou a CONNECTED';
END $t$;
ROLLBACK;
