-- Verificação: cliente cujo gatilho falhou (nenhum pedido criado) depois da
-- importação concluída volta para a fila pela rotina. Desfaz tudo.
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
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,scope,email)
  VALUES (v_prof,'google','CONNECTED','x','openid https://www.googleapis.com/auth/contacts','a@gmail.com');
  UPDATE public.professional_calendar_tokens SET contatos_importados_em = now() WHERE professional_id=v_prof;
  INSERT INTO public.clients(shop_id,name,phone) VALUES (v_shop,'Gatilho perdido','11966660000') RETURNING id INTO v_cli;
  -- simula a falha do gatilho: some o pedido e o cliente foi alterado há 10 min
  DELETE FROM public.outbox_events WHERE aggregate_id=v_cli;
  ALTER TABLE public.clients DISABLE TRIGGER USER;
  UPDATE public.clients SET updated_at = now() - interval '10 minutes' WHERE id=v_cli;
  ALTER TABLE public.clients ENABLE TRIGGER USER;
  PERFORM public.brizu_importar_contatos_pendentes();
  SELECT count(*) INTO n FROM public.outbox_events WHERE aggregate_id=v_cli AND status='PENDING';
  IF n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'FALHOU: gatilho perdido voltou para a fila: % (esperado 1)', n; END IF;
  RAISE NOTICE 'gatilho perdido voltou para a fila: % (esperado 1)', n;
  PERFORM public.brizu_importar_contatos_pendentes();
  SELECT count(*) INTO n FROM public.outbox_events WHERE aggregate_id=v_cli;
  IF n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'FALHOU: rodar de novo nao duplica: % (esperado 1)', n; END IF;
  RAISE NOTICE 'rodar de novo nao duplica: % (esperado 1)', n;
  -- reserva sem contato (tentativa que caiu) e gatilho perdido
  DELETE FROM public.outbox_events WHERE aggregate_id=v_cli;
  INSERT INTO public.client_google_contacts(client_id,shop_id,professional_id,conta_google,reservado_em)
    VALUES (v_cli, v_shop, v_prof, 'a@gmail.com', now() - interval '20 minutes');
  ALTER TABLE public.clients DISABLE TRIGGER USER;
  UPDATE public.clients SET updated_at = now() - interval '10 minutes' WHERE id=v_cli;
  ALTER TABLE public.clients ENABLE TRIGGER USER;
  PERFORM public.brizu_importar_contatos_pendentes();
  SELECT count(*) INTO n FROM public.outbox_events WHERE aggregate_id=v_cli AND status='PENDING';
  IF n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'FALHOU: reserva sem contato tambem volta: % (esperado 1)', n; END IF;
  RAISE NOTICE 'reserva sem contato tambem volta: % (esperado 1)', n;
END $t$;
ROLLBACK;
