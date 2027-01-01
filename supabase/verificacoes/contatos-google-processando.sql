-- Verificação: com o cliente EM PROCESSAMENTO, a importação não cria um
-- segundo pedido para ele. Roda em transação e desfaz tudo.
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
DECLARE v_shop uuid; v_prof uuid; v_cli uuid; v_ev uuid; n int;
BEGIN
  SELECT s.id, p.id INTO v_shop, v_prof FROM public.shops s JOIN public.professionals p ON p.shop_id=s.id AND p.user_id=s.owner_id LIMIT 1;
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  INSERT INTO public.clients(shop_id,name,phone) VALUES (v_shop,'Em processamento','11977778888') RETURNING id INTO v_cli;
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,scope,email)
  VALUES (v_prof,'google','CONNECTED','x','openid https://www.googleapis.com/auth/contacts','a@gmail.com');
  INSERT INTO public.domain_events(tenant_id,aggregate_type,aggregate_id,event_type,payload)
    VALUES (v_shop,'client',v_cli,'CLIENT_UPSERTED','{}') RETURNING id INTO v_ev;
  INSERT INTO public.outbox_events(tenant_id,event_id,event_type,aggregate_id,channel,status,claimed_at,lease_expires_at,payload)
    VALUES (v_shop,v_ev,'CLIENT_UPSERTED',v_cli,'google_contacts','PROCESSING',now(),now()+interval '2 minutes',
            jsonb_build_object('client_id',v_cli,'professional_id',v_prof));
  PERFORM public.brizu_enfileirar_contatos_da_loja(v_prof, 100000);
  PERFORM public.brizu_enfileirar_contatos_da_loja(v_prof, 100000);
  SELECT count(*) INTO n FROM public.outbox_events WHERE aggregate_id=v_cli AND channel='google_contacts';
  IF n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'FALHOU: pedidos do cliente em processamento: % (esperado 1)', n; END IF;
  RAISE NOTICE 'pedidos do cliente em processamento: % (esperado 1)', n;
  -- recuperação (só sem pedido ativo) também não cria outro enquanto PROCESSING
  PERFORM private.brizu_enfileirar_contato_google(v_shop, v_cli, v_prof, true);
  SELECT count(*) INTO n FROM public.outbox_events WHERE aggregate_id=v_cli AND channel='google_contacts';
  IF n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'FALHOU: recuperacao com pedido em processamento: % (esperado 1)', n; END IF;
  RAISE NOTICE 'recuperacao com pedido em processamento: % (esperado 1)', n;
  -- o gatilho (alteração nova) cria UM pedido novo com os dados novos
  PERFORM private.brizu_enfileirar_contato_google(v_shop, v_cli, v_prof, false);
  PERFORM private.brizu_enfileirar_contato_google(v_shop, v_cli, v_prof, false);
  SELECT count(*) INTO n FROM public.outbox_events WHERE aggregate_id=v_cli AND channel='google_contacts';
  IF n IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'FALHOU: alteracao durante o processamento: % (esperado 2)', n; END IF;
  RAISE NOTICE 'alteracao durante o processamento: % (esperado 2)', n;
END $t$;
ROLLBACK;
