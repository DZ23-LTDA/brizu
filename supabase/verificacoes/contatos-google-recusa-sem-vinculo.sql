-- Verificação: recusa PERMANENTE (403/4xx) ao CRIAR apaga a reserva (sem
-- vínculo). O cliente foi alterado há pouco (dentro da janela da recuperação
-- de gatilho perdido). Duas rodadas da rotina NÃO podem repor o pedido: o
-- pedido que falhou é posterior à última alteração do cliente. Desfaz tudo.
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
DECLARE v_shop uuid; v_prof uuid; c1 uuid; c2 uuid; e uuid; n1 int; n2 int; quando timestamptz := now() - interval '20 minutes';
BEGIN
  SELECT s.id, p.id INTO v_shop, v_prof FROM public.shops s JOIN public.professionals p ON p.shop_id=s.id AND p.user_id=s.owner_id LIMIT 1;
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,scope,email,contatos_importados_em)
  VALUES (v_prof,'google','CONNECTED','x','openid https://www.googleapis.com/auth/contacts','a@gmail.com',now());
  -- importação inicial já concluída (o gatilho do token zera no insert)
  UPDATE public.professional_calendar_tokens SET contatos_importados_em = now() WHERE professional_id=v_prof;
  -- clientes "alterados há 20 minutos" (gatilhos desligados só aqui, para datar)
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients(shop_id,name,phone,created_at,updated_at)
    VALUES (v_shop,'Recusa 400 sem vinculo','11912349001',quando,quando) RETURNING id INTO c1;
  INSERT INTO public.clients(shop_id,name,phone,created_at,updated_at)
    VALUES (v_shop,'Recusa 403 sem vinculo','11912349002',quando,quando) RETURNING id INTO c2;
  INSERT INTO public.domain_events(tenant_id,aggregate_type,aggregate_id,event_type,payload)
    VALUES (v_shop,'client',c1,'CLIENT_UPSERTED','{}') RETURNING id INTO e;
  INSERT INTO public.outbox_events(tenant_id,event_id,event_type,aggregate_id,channel,status,last_error,created_at,payload)
    VALUES (v_shop,e,'CLIENT_UPSERTED',c1,'google_contacts','DEAD_LETTER','google_contacts_recusado_400',quando,'{}');
  INSERT INTO public.domain_events(tenant_id,aggregate_type,aggregate_id,event_type,payload)
    VALUES (v_shop,'client',c2,'CLIENT_UPSERTED','{}') RETURNING id INTO e;
  INSERT INTO public.outbox_events(tenant_id,event_id,event_type,aggregate_id,channel,status,last_error,created_at,payload)
    VALUES (v_shop,e,'CLIENT_UPSERTED',c2,'google_contacts','DEAD_LETTER','google_contacts_proibido_403:criar',quando,'{}');
  SET LOCAL session_replication_role = origin;
  -- sem vínculo (soltarReserva apagou)
  DELETE FROM public.client_google_contacts WHERE client_id IN (c1, c2);

  PERFORM public.brizu_importar_contatos_pendentes(false);
  PERFORM public.brizu_importar_contatos_pendentes(false);
  -- e também a varredura diária completa
  PERFORM public.brizu_importar_contatos_pendentes(true);
  SELECT count(*) INTO n1 FROM public.outbox_events WHERE aggregate_id=c1 AND status IN ('PENDING','PROCESSING');
  SELECT count(*) INTO n2 FROM public.outbox_events WHERE aggregate_id=c2 AND status IN ('PENDING','PROCESSING');
  IF n1 <> 0 OR n2 <> 0 THEN
    RAISE EXCEPTION 'FALHOU: recusa permanente sem vinculo voltou para a fila (400: %, 403: %)', n1, n2;
  END IF;
  RAISE NOTICE 'recusa 400 e 403 sem vinculo, duas rodadas: nenhum pedido novo';
END $t$;
ROLLBACK;
