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
DECLARE v_shop uuid; v_prof uuid; v_cli uuid; n int;
BEGIN
  SELECT s.id, p.id INTO v_shop, v_prof FROM public.shops s JOIN public.professionals p ON p.shop_id=s.id AND p.user_id=s.owner_id LIMIT 1;
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  INSERT INTO public.clients(shop_id,name,phone) VALUES (v_shop,'Falhou de vez','11933334444') RETURNING id INTO v_cli;
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,scope,email,contatos_importados_em)
  VALUES (v_prof,'google','CONNECTED','x','openid https://www.googleapis.com/auth/contacts','a@gmail.com', now());
  UPDATE public.professional_calendar_tokens SET contatos_importados_em = now() WHERE professional_id=v_prof;
  -- reserva sem contato há 2 horas e fila esgotada (DEAD_LETTER)
  INSERT INTO public.client_google_contacts(client_id,shop_id,professional_id,conta_google,reservado_em)
  VALUES (v_cli, v_shop, v_prof, 'a@gmail.com', now() - interval '2 hours');
  DELETE FROM public.outbox_events WHERE aggregate_id=v_cli;
  SELECT public.brizu_importar_contatos_pendentes() INTO n;
  SELECT count(*) INTO n FROM public.outbox_events WHERE aggregate_id=v_cli AND status='PENDING';
  IF n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'FALHOU: cliente que falhou de vez voltou para a fila: % (esperado 1)', n; END IF;
  RAISE NOTICE 'cliente que falhou de vez voltou para a fila: % (esperado 1)', n;
  DELETE FROM public.outbox_events WHERE aggregate_id=v_cli;
  -- reconectar zera a marca; a importação de novo pega o vínculo sem contato
  UPDATE public.professional_calendar_tokens SET contatos_importados_em = NULL WHERE professional_id=v_prof;
  SELECT public.brizu_enfileirar_contatos_da_loja(v_prof, 1000) INTO n;
  SELECT count(*) INTO n FROM public.outbox_events WHERE aggregate_id=v_cli AND status='PENDING';
  IF n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'FALHOU: importacao tambem pega vinculo sem contato: % (esperado 1)', n; END IF;
  RAISE NOTICE 'importacao tambem pega vinculo sem contato: % (esperado 1)', n;
END $t$;
ROLLBACK;
