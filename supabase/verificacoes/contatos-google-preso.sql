-- Verificação: evento de Contatos preso em PROCESSING (processador caiu)
-- volta para a fila; o preso é encerrado. Roda em transação e desfaz tudo.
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
DECLARE v_shop uuid; v_prof uuid; v_cli uuid; v_ev uuid; v_ob uuid; n int; st text;
BEGIN
  SELECT s.id, p.id INTO v_shop, v_prof FROM public.shops s JOIN public.professionals p ON p.shop_id=s.id AND p.user_id=s.owner_id LIMIT 1;
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  INSERT INTO public.clients(shop_id,name,phone) VALUES (v_shop,'Preso','11955556666') RETURNING id INTO v_cli;
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,scope,email)
  VALUES (v_prof,'google','CONNECTED','x','openid https://www.googleapis.com/auth/contacts','a@gmail.com');
  UPDATE public.professional_calendar_tokens SET contatos_importados_em = now() WHERE professional_id=v_prof;
  INSERT INTO public.domain_events(tenant_id,aggregate_type,aggregate_id,event_type,payload)
    VALUES (v_shop,'client',v_cli,'CLIENT_UPSERTED','{}') RETURNING id INTO v_ev;
  INSERT INTO public.outbox_events(tenant_id,event_id,event_type,aggregate_id,channel,status,claimed_at,lease_expires_at,payload)
    VALUES (v_shop,v_ev,'CLIENT_UPSERTED',v_cli,'google_contacts','PROCESSING',now()-interval '20 minutes',now()-interval '18 minutes',
            jsonb_build_object('client_id',v_cli,'professional_id',v_prof)) RETURNING id INTO v_ob;
  PERFORM public.brizu_importar_contatos_pendentes();
  SELECT status::text INTO st FROM public.outbox_events WHERE id=v_ob;
  SELECT count(*) INTO n FROM public.outbox_events WHERE aggregate_id=v_cli AND status='PENDING';
  IF st IS DISTINCT FROM 'DEAD_LETTER' OR n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'FALHOU: preso % novo pendente %', st, n; END IF;
  RAISE NOTICE 'preso agora: % | novo pendente: % (esperado DEAD_LETTER | 1)', st, n;
END $t$;
ROLLBACK;
