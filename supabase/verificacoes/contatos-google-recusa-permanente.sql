-- Verificação: recusa PERMANENTE do Google (403) que foi para a lista de
-- falhas NÃO volta sozinha para a fila; falha temporária volta. Desfaz tudo.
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
DECLARE v_shop uuid; v_prof uuid; c403 uuid; ctemp uuid; e1 uuid; e2 uuid; n1 int; n2 int;
BEGIN
  SELECT s.id, p.id INTO v_shop, v_prof FROM public.shops s JOIN public.professionals p ON p.shop_id=s.id AND p.user_id=s.owner_id LIMIT 1;
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  INSERT INTO public.clients(shop_id,name,phone) VALUES (v_shop,'Recusa 403','11912340001') RETURNING id INTO c403;
  INSERT INTO public.clients(shop_id,name,phone) VALUES (v_shop,'Falha rede','11912340002') RETURNING id INTO ctemp;
  -- realista: o cliente foi alterado ANTES dos pedidos que falharam
  SET LOCAL session_replication_role = replica;
  UPDATE public.clients SET updated_at = now() - interval '2 hours' WHERE id IN (c403, ctemp);
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,scope,email)
  VALUES (v_prof,'google','CONNECTED','x','openid https://www.googleapis.com/auth/contacts','a@gmail.com');
  UPDATE public.professional_calendar_tokens SET contatos_importados_em = now() WHERE professional_id=v_prof;
  INSERT INTO public.client_google_contacts(client_id,shop_id,professional_id,conta_google,reservado_em) VALUES
    (c403, v_shop, v_prof, 'a@gmail.com', now() - interval '2 hours'),
    (ctemp, v_shop, v_prof, 'a@gmail.com', now() - interval '2 hours');
  INSERT INTO public.domain_events(tenant_id,aggregate_type,aggregate_id,event_type,payload) VALUES (v_shop,'client',c403,'CLIENT_UPSERTED','{}') RETURNING id INTO e1;
  INSERT INTO public.domain_events(tenant_id,aggregate_type,aggregate_id,event_type,payload) VALUES (v_shop,'client',ctemp,'CLIENT_UPSERTED','{}') RETURNING id INTO e2;
  INSERT INTO public.outbox_events(tenant_id,event_id,event_type,aggregate_id,channel,status,last_error,created_at,payload) VALUES
    (v_shop,e1,'CLIENT_UPSERTED',c403,'google_contacts','DEAD_LETTER','google_contacts_proibido_403:listar',now()-interval '90 minutes','{}'),
    (v_shop,e2,'CLIENT_UPSERTED',ctemp,'google_contacts','DEAD_LETTER','google_contacts_temporario:rede',now()-interval '90 minutes','{}');
  PERFORM public.brizu_importar_contatos_pendentes();
  SELECT count(*) INTO n1 FROM public.outbox_events WHERE aggregate_id=c403 AND status='PENDING';
  SELECT count(*) INTO n2 FROM public.outbox_events WHERE aggregate_id=ctemp AND status='PENDING';
  IF n1 IS DISTINCT FROM 0 OR n2 IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'FALHOU: recusa 403 % / temporaria %', n1, n2; END IF;
  RAISE NOTICE 'recusa 403 voltou: % (esperado 0) | falha temporaria voltou: % (esperado 1)', n1, n2;
END $t$;
ROLLBACK;
