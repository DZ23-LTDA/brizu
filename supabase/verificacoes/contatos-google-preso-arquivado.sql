-- Verificação: evento preso em PROCESSING de cliente ARQUIVADO sai de
-- PROCESSING com motivo próprio e não gera pedido novo. Desfaz tudo.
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
DECLARE v_shop uuid; v_prof uuid; v_cli uuid; v_ev uuid; v_out uuid; v_st text; v_err text; n int;
BEGIN
  SELECT s.id, p.id INTO v_shop, v_prof FROM public.shops s JOIN public.professionals p ON p.shop_id=s.id AND p.user_id=s.owner_id LIMIT 1;
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,scope,email,contatos_importados_em)
  VALUES (v_prof,'google','CONNECTED','x','openid https://www.googleapis.com/auth/contacts','a@gmail.com',now());
  INSERT INTO public.clients(shop_id,name,phone) VALUES (v_shop,'Arquivado preso','11955554444') RETURNING id INTO v_cli;
  DELETE FROM public.outbox_events WHERE aggregate_id=v_cli AND channel='google_contacts';
  INSERT INTO public.domain_events(tenant_id,aggregate_type,aggregate_id,event_type,payload)
    VALUES (v_shop,'client',v_cli,'CLIENT_UPSERTED','{}') RETURNING id INTO v_ev;
  INSERT INTO public.outbox_events(tenant_id,event_id,event_type,aggregate_id,channel,status,claimed_at,lease_expires_at,created_at,payload)
    VALUES (v_shop,v_ev,'CLIENT_UPSERTED',v_cli,'google_contacts','PROCESSING',
            now()-interval '1 hour',now()-interval '30 minutes',now()-interval '1 hour',
            jsonb_build_object('client_id',v_cli,'professional_id',v_prof))
    RETURNING id INTO v_out;
  UPDATE public.clients SET archived_at=now() WHERE id=v_cli;
  -- o arquivamento pode ter enfileirado: o cenário é só o preso
  DELETE FROM public.outbox_events WHERE aggregate_id=v_cli AND channel='google_contacts' AND id<>v_out;
  PERFORM public.brizu_importar_contatos_pendentes();
  SELECT status, last_error INTO v_st, v_err FROM public.outbox_events WHERE id=v_out;
  SELECT count(*) INTO n FROM public.outbox_events
   WHERE aggregate_id=v_cli AND channel='google_contacts' AND status IN ('PENDING','PROCESSING');
  IF v_st <> 'DEAD_LETTER' OR v_err <> 'cliente_arquivado_ou_removido' OR n <> 0 THEN
    RAISE EXCEPTION 'FALHOU: arquivado preso ficou % / % com % abertos', v_st, v_err, n;
  END IF;
  RAISE NOTICE 'arquivado preso: % (%), nenhum pedido aberto', v_st, v_err;
END $t$;
ROLLBACK;
