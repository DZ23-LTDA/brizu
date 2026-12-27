-- Prova da migração 20261124001900 (trava durável do envio do WhatsApp).
-- Chama as três funções como service_role e confere as transições:
--   * reserva nova -> 'reservado'; a mesma chave de novo -> 'em_andamento';
--   * concluir grava o recibo; reservar depois -> 'enviado' com o recibo
--     (replay); concluir de novo com o MESMO recibo é idempotente, com OUTRO é
--     conflito (23505); liberar um envio já feito não mexe nele;
--   * liberar (falha definitiva) -> 'falhou'; reservar de novo -> 'reservado'
--     (tentativas 2);
--   * desfecho incerto -> 'incerto': reservar dá 'em_andamento' mesmo muito
--     tempo depois (nunca vence); a reconciliação conclui com o recibo;
--   * reserva SEM desfecho há 10 min ou mais (o processo caiu) vence: reservar
--     retoma ('reservado', tentativas 2); com menos de 10 min, não;
--   * cerca do início do POST (brizu_whatsapp_iniciar_envio): só a MESMA
--     tentativa, com a reserva válida, passa a 'enviando'; 'enviando' nunca
--     vence (reservar dá 'em_andamento' mesmo um dia depois);
--   * a mesma chave em outra loja é outro envio; chave vazia é recusada;
--   * ACL: só service_role executa; authenticated e anon não; a tabela privada
--     não é lida por authenticated.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-8000-00000000f301', 'dona-a-1900@teste.invalid'),
  ('00000000-0000-4000-8000-00000000f302', 'dona-b-1900@teste.invalid');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-00000000f310', '00000000-0000-4000-8000-00000000f301', 'Loja A 1900', 'loja-a-1900', 'America/Sao_Paulo'),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-00000000f311', '00000000-0000-4000-8000-00000000f302', 'Loja B 1900', 'loja-b-1900', 'America/Sao_Paulo');
SET LOCAL session_replication_role = origin;

-- 0) ACL
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.brizu_whatsapp_reservar_envio(uuid,text)',
    'public.brizu_whatsapp_concluir_envio(uuid,text,text)',
    'public.brizu_whatsapp_liberar_envio(uuid,text,text)',
    'public.brizu_whatsapp_marcar_incerto(uuid,text,text)',
    'public.brizu_whatsapp_iniciar_envio(uuid,text,integer)'] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'só o service_role pode executar %', f;
    END IF;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'o service_role tem de executar %', f;
    END IF;
  END LOOP;
  IF has_table_privilege('authenticated', 'private.whatsapp_envios', 'SELECT')
     OR has_table_privilege('anon', 'private.whatsapp_envios', 'SELECT') THEN
    RAISE EXCEPTION 'a tabela privada da trava não pode ser lida pelo cliente';
  END IF;
END $$;

SET LOCAL ROLE service_role;
DO $$
DECLARE
  a uuid := '00000000-0000-4000-8000-00000000f310';
  b uuid := '00000000-0000-4000-8000-00000000f311';
  v text;
  r text;
BEGIN
  -- reserva nova e a mesma chave de novo
  SELECT situacao INTO v FROM public.brizu_whatsapp_reservar_envio(a, 'review-reply:r1');
  IF v <> 'reservado' THEN RAISE EXCEPTION '1ª reserva devia ser reservado, foi %', v; END IF;
  SELECT situacao INTO v FROM public.brizu_whatsapp_reservar_envio(a, '  review-reply:r1  ');
  IF v <> 'em_andamento' THEN RAISE EXCEPTION 'a mesma chave (com espaços) devia estar em_andamento, foi %', v; END IF;

  -- liberar antes do recibo não vale para envio já concluído (ainda reservado aqui)
  PERFORM public.brizu_whatsapp_concluir_envio(a, 'review-reply:r1', 'wamid.1');
  SELECT situacao || '|' || coalesce(provider_message_id, '') INTO v
    FROM public.brizu_whatsapp_reservar_envio(a, 'review-reply:r1');
  IF v <> 'enviado|wamid.1' THEN RAISE EXCEPTION 'replay devia devolver enviado com o recibo, foi %', v; END IF;
  IF NOT public.brizu_whatsapp_concluir_envio(a, 'review-reply:r1', 'wamid.1') THEN
    RAISE EXCEPTION 'concluir de novo com o mesmo recibo devia ser idempotente';
  END IF;
  BEGIN
    PERFORM public.brizu_whatsapp_concluir_envio(a, 'review-reply:r1', 'wamid.2');
    RAISE EXCEPTION 'outro recibo para a mesma chave devia ser conflito';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  IF public.brizu_whatsapp_liberar_envio(a, 'review-reply:r1', 'x') IS NOT NULL THEN
    RAISE EXCEPTION 'liberar não pode mexer num envio já feito';
  END IF;

  -- falha definitiva libera; a próxima reserva pega de novo
  SELECT situacao INTO v FROM public.brizu_whatsapp_reservar_envio(a, 'event-2');
  IF NOT public.brizu_whatsapp_liberar_envio(a, 'event-2', 'whatsapp_evolution_provider_not_configured') THEN
    RAISE EXCEPTION 'liberar a reserva devia confirmar';
  END IF;
  SELECT situacao INTO v FROM public.brizu_whatsapp_reservar_envio(a, 'event-2');
  IF v <> 'reservado' THEN
    RAISE EXCEPTION 'depois da falha a chave devia ser reservada de novo; foi %', v;
  END IF;

  -- desfecho incerto: nunca vence nem reenvia; a reconciliação conclui
  SELECT situacao INTO v FROM public.brizu_whatsapp_reservar_envio(a, 'incerta');
  IF NOT public.brizu_whatsapp_marcar_incerto(a, 'incerta', 'whatsapp_evolution_send_error') THEN
    RAISE EXCEPTION 'marcar incerto devia confirmar';
  END IF;
  IF public.brizu_whatsapp_liberar_envio(a, 'incerta', 'x') IS NOT NULL THEN
    RAISE EXCEPTION 'liberar não pode mexer num envio incerto (pode ter saído)';
  END IF;
  SELECT situacao INTO v FROM public.brizu_whatsapp_reservar_envio(a, 'incerta');
  IF v <> 'em_andamento' THEN RAISE EXCEPTION 'incerto devia dar em_andamento, deu %', v; END IF;

  -- cerca: tentativa errada não inicia; a certa inicia ('enviando'); depois
  -- disso a chave não é retomada nem liberada pelo vencimento
  SELECT situacao INTO v FROM public.brizu_whatsapp_reservar_envio(a, 'cerca');
  IF public.brizu_whatsapp_iniciar_envio(a, 'cerca', 2) THEN
    RAISE EXCEPTION 'tentativa errada não pode iniciar o envio';
  END IF;
  IF NOT public.brizu_whatsapp_iniciar_envio(a, 'cerca', 1) THEN
    RAISE EXCEPTION 'a própria tentativa devia iniciar o envio';
  END IF;
  IF public.brizu_whatsapp_iniciar_envio(a, 'cerca', 1) THEN
    RAISE EXCEPTION 'iniciar duas vezes não pode valer';
  END IF;
  SELECT situacao INTO v FROM public.brizu_whatsapp_reservar_envio(a, 'cerca');
  IF v <> 'em_andamento' THEN RAISE EXCEPTION 'enviando devia dar em_andamento, deu %', v; END IF;

  -- outra loja, mesma chave: envio diferente
  SELECT situacao INTO v FROM public.brizu_whatsapp_reservar_envio(b, 'review-reply:r1');
  IF v <> 'reservado' THEN RAISE EXCEPTION 'a mesma chave em outra loja devia ser reservada, foi %', v; END IF;

  -- concluir sem reserva e sem recibo são recusados
  BEGIN
    PERFORM public.brizu_whatsapp_concluir_envio(a, 'sem-reserva', 'wamid.9');
    RAISE EXCEPTION 'concluir sem reserva devia falhar';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    PERFORM public.brizu_whatsapp_concluir_envio(a, 'event-2', '  ');
    RAISE EXCEPTION 'concluir sem recibo devia falhar';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  -- chave vazia
  BEGIN
    PERFORM public.brizu_whatsapp_reservar_envio(a, '   ');
    RAISE EXCEPTION 'chave vazia devia ser recusada';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;
RESET ROLE;

-- o tempo passa (como postgres): a reserva 'incerta' e o 'enviando' ficam com
-- 1 dia; uma reserva sem desfecho fica com 11 minutos; outra com 9
INSERT INTO private.whatsapp_envios (shop_id, external_id, situacao, reservado_em) VALUES
  ('00000000-0000-4000-8000-00000000f310', 'vencida', 'reservado', now() - interval '11 minutes'),
  ('00000000-0000-4000-8000-00000000f310', 'recente', 'reservado', now() - interval '9 minutes');
UPDATE private.whatsapp_envios SET reservado_em = now() - interval '1 day', atualizado_em = now() - interval '1 day'
 WHERE shop_id = '00000000-0000-4000-8000-00000000f310' AND external_id IN ('incerta', 'cerca');

SET LOCAL ROLE service_role;
DO $$
DECLARE
  a uuid := '00000000-0000-4000-8000-00000000f310';
  v text;
BEGIN
  SELECT situacao INTO v FROM public.brizu_whatsapp_reservar_envio(a, 'vencida');
  IF v <> 'reservado' THEN RAISE EXCEPTION 'reserva vencida devia ser retomada, deu %', v; END IF;
  -- a chamada antiga (tentativa 1) não passa da cerca; a nova (2) passa
  IF public.brizu_whatsapp_iniciar_envio(a, 'vencida', 1) THEN
    RAISE EXCEPTION 'a tentativa vencida não pode iniciar o envio';
  END IF;
  SELECT situacao INTO v FROM public.brizu_whatsapp_reservar_envio(a, 'cerca');
  IF v <> 'em_andamento' THEN RAISE EXCEPTION 'enviando com 1 dia não vence, deu %', v; END IF;
  -- liberação manual de 'enviando' (conferido fora que nada saiu)
  IF NOT public.brizu_whatsapp_liberar_incerto(a, 'cerca', 'conferido no WhatsApp: não saiu') THEN
    RAISE EXCEPTION 'a liberação manual devia aceitar enviando';
  END IF;
  SELECT situacao INTO v FROM public.brizu_whatsapp_reservar_envio(a, 'recente');
  IF v <> 'em_andamento' THEN RAISE EXCEPTION 'reserva com 9 min ainda vale, deu %', v; END IF;
  SELECT situacao INTO v FROM public.brizu_whatsapp_reservar_envio(a, 'incerta');
  IF v <> 'em_andamento' THEN RAISE EXCEPTION 'incerto com 1 dia não vence, deu %', v; END IF;
  -- a reconciliação acha o recibo do envio incerto
  PERFORM public.brizu_whatsapp_concluir_envio(a, 'incerta', 'wamid.inc');
  SELECT situacao || '|' || provider_message_id INTO v FROM public.brizu_whatsapp_reservar_envio(a, 'incerta');
  IF v <> 'enviado|wamid.inc' THEN RAISE EXCEPTION 'incerto conciliado devia virar enviado, deu %', v; END IF;
END $$;
RESET ROLE;

-- estado gravado (lido como postgres: a tabela é privada)
DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(shop_id::text || ':' || external_id || '=' || situacao || '/' || tentativas
                    || '/' || coalesce(provider_message_id, '-'), ', ' ORDER BY shop_id, external_id)
    INTO v FROM private.whatsapp_envios
   WHERE shop_id IN ('00000000-0000-4000-8000-00000000f310', '00000000-0000-4000-8000-00000000f311');
  IF v IS DISTINCT FROM
     '00000000-0000-4000-8000-00000000f310:cerca=falhou/1/-, '
     || '00000000-0000-4000-8000-00000000f310:event-2=reservado/2/-, '
     || '00000000-0000-4000-8000-00000000f310:incerta=enviado/1/wamid.inc, '
     || '00000000-0000-4000-8000-00000000f310:recente=reservado/1/-, '
     || '00000000-0000-4000-8000-00000000f310:review-reply:r1=enviado/1/wamid.1, '
     || '00000000-0000-4000-8000-00000000f310:vencida=reservado/2/-, '
     || '00000000-0000-4000-8000-00000000f311:review-reply:r1=reservado/1/-' THEN
    RAISE EXCEPTION 'estado da trava inesperado: %', v;
  END IF;
END $$;

-- authenticated não executa
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM public.brizu_whatsapp_reservar_envio('00000000-0000-4000-8000-00000000f310', 'x');
  RAISE EXCEPTION 'authenticated executou a reserva';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE 'envio único do WhatsApp OK'; END $$;
ROLLBACK;
