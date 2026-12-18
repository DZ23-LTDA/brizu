-- Verificação: na recuperação de evento preso, se repor o pedido FALHAR, o
-- evento original NÃO pode ficar morto — continua PROCESSING para a próxima
-- rodada. Depois, sem a falha, ele é encerrado e o substituto é criado.
-- Roda em transação e desfaz tudo.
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
DECLARE v_shop uuid; v_prof uuid; v_cli uuid; v_ev uuid; v_out uuid; v_st text; n int;
BEGIN
  SELECT s.id, p.id INTO v_shop, v_prof FROM public.shops s JOIN public.professionals p ON p.shop_id=s.id AND p.user_id=s.owner_id LIMIT 1;
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  INSERT INTO public.clients(shop_id,name,phone) VALUES (v_shop,'Preso antigo','11966665555') RETURNING id INTO v_cli;
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,scope,email,contatos_importados_em)
  VALUES (v_prof,'google','CONNECTED','x','openid https://www.googleapis.com/auth/contacts','a@gmail.com',now());
  -- o gatilho do cadastro já pode ter enfileirado: limpa para o cenário
  DELETE FROM public.outbox_events WHERE aggregate_id=v_cli AND channel='google_contacts';
  INSERT INTO public.domain_events(tenant_id,aggregate_type,aggregate_id,event_type,payload)
    VALUES (v_shop,'client',v_cli,'CLIENT_UPSERTED','{}') RETURNING id INTO v_ev;
  INSERT INTO public.outbox_events(tenant_id,event_id,event_type,aggregate_id,channel,status,claimed_at,lease_expires_at,created_at,payload)
    VALUES (v_shop,v_ev,'CLIENT_UPSERTED',v_cli,'google_contacts','PROCESSING',
            now()-interval '1 hour',now()-interval '30 minutes',now()-interval '1 hour',
            jsonb_build_object('client_id',v_cli,'professional_id',v_prof))
    RETURNING id INTO v_out;

  -- falha forçada exatamente ao criar o substituto
  CREATE FUNCTION pg_temp.falhar() RETURNS trigger LANGUAGE plpgsql AS
    $f$ BEGIN RAISE EXCEPTION 'falha_simulada'; END $f$;
  CREATE TRIGGER falhar_insert BEFORE INSERT ON public.outbox_events
    FOR EACH ROW EXECUTE FUNCTION pg_temp.falhar();
  PERFORM public.brizu_importar_contatos_pendentes();
  SELECT status INTO v_st FROM public.outbox_events WHERE id=v_out;
  IF v_st <> 'PROCESSING' THEN
    RAISE EXCEPTION 'FALHOU: com erro ao repor, o original ficou % (esperado PROCESSING)', v_st;
  END IF;
  RAISE NOTICE 'falha ao repor: original continua %', v_st;

  DROP TRIGGER falhar_insert ON public.outbox_events;
  PERFORM public.brizu_importar_contatos_pendentes();
  SELECT status INTO v_st FROM public.outbox_events WHERE id=v_out;
  SELECT count(*) INTO n FROM public.outbox_events
   WHERE aggregate_id=v_cli AND channel='google_contacts' AND status='PENDING';
  IF v_st <> 'DEAD_LETTER' OR n <> 1 THEN
    RAISE EXCEPTION 'FALHOU: sem erro, original % e pendentes % (esperado DEAD_LETTER e 1)', v_st, n;
  END IF;
  RAISE NOTICE 'sem falha: original % e 1 pedido novo pendente', v_st;

  -- Dono SEM Google conectado: o preso é encerrado com motivo próprio e, ao
  -- reconectar, o cliente (contato desatualizado) volta para a fila.
  DELETE FROM public.outbox_events WHERE aggregate_id=v_cli AND channel='google_contacts';
  INSERT INTO public.client_google_contacts(client_id,shop_id,professional_id,resource_name,conta_google,synced_at)
    VALUES (v_cli,v_shop,v_prof,'people/c1','a@gmail.com',now()-interval '3 days')
    ON CONFLICT (client_id) DO UPDATE SET resource_name='people/c1', conta_google='a@gmail.com',
      professional_id=v_prof, synced_at=now()-interval '3 days';
  UPDATE public.clients SET name='Preso antigo (editado)' WHERE id=v_cli;
  DELETE FROM public.outbox_events WHERE aggregate_id=v_cli AND channel='google_contacts';
  INSERT INTO public.domain_events(tenant_id,aggregate_type,aggregate_id,event_type,payload)
    VALUES (v_shop,'client',v_cli,'CLIENT_UPSERTED','{}') RETURNING id INTO v_ev;
  INSERT INTO public.outbox_events(tenant_id,event_id,event_type,aggregate_id,channel,status,claimed_at,lease_expires_at,created_at,payload)
    VALUES (v_shop,v_ev,'CLIENT_UPSERTED',v_cli,'google_contacts','PROCESSING',
            now()-interval '1 hour',now()-interval '30 minutes',now()-interval '1 hour',
            jsonb_build_object('client_id',v_cli,'professional_id',v_prof))
    RETURNING id INTO v_out;
  UPDATE public.professional_calendar_tokens SET state='TOKEN_EXPIRED' WHERE professional_id=v_prof;
  PERFORM public.brizu_importar_contatos_pendentes();
  SELECT status INTO v_st FROM public.outbox_events WHERE id=v_out;
  IF v_st <> 'DEAD_LETTER' OR NOT EXISTS (
       SELECT 1 FROM public.outbox_events WHERE id=v_out
          AND last_error='sem_conexao_google_volta_ao_reconectar') THEN
    RAISE EXCEPTION 'FALHOU: sem dono conectado, original % sem o motivo esperado', v_st;
  END IF;
  -- reconecta a MESMA conta: a importação em lote repõe o contato desatualizado
  UPDATE public.professional_calendar_tokens SET state='CONNECTED' WHERE professional_id=v_prof;
  PERFORM public.brizu_enfileirar_contatos_da_loja(v_prof, 100000);
  SELECT count(*) INTO n FROM public.outbox_events
   WHERE aggregate_id=v_cli AND channel='google_contacts' AND status='PENDING';
  IF n <> 1 THEN
    RAISE EXCEPTION 'FALHOU: ao reconectar o cliente desatualizado nao voltou (pendentes %)', n;
  END IF;
  RAISE NOTICE 'sem dono conectado: encerrado com motivo; ao reconectar voltou para a fila';
END $t$;
ROLLBACK;
