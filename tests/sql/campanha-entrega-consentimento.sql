-- Entrega de campanha com o consentimento conferido NO ENVIO (consumidor do
-- outbox, src/lib/realtime/campanha-whatsapp.server.ts) e a reconciliação pela
-- trava do hub (migração 20261124001900), pelas RPCs reais:
--   * a gerente dispara; cinco clientes com consentimento entram na fila;
--   * 'Revoga' revoga ENTRE a fila e o envio: preflight e início não devolvem
--     nada; vira 'skipped' (marketing_consent_not_active_at_dispatch) sem
--     marcar início no outbox;
--   * 'Fica': o início marca delivery_started_at UMA vez (um segundo início é
--     recusado) e o ack grava o recibo;
--   * 'Recon' e 'Falha' começaram, mas o desfecho não foi gravado (o worker
--     caiu): a reconciliação usa a trava do hub — 'enviado' -> ack com o
--     recibo e o evento fecha; 'falhou' (nada saiu) -> volta à fila para nova
--     tentativa (nunca falha o destinatário por uma tentativa antiga);
--   * 'Incerto': trava incerta -> a reconciliação NÃO mexe (a campanha segue
--     enviando); depois da liberação manual (com motivo: conferido que nada
--     saiu), ela volta à fila para nova tentativa;
--   * as RPCs de entrega e de reconciliação são só do servidor.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-00000000f401', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-1900e@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-00000000f402', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gerente-1900e@teste.invalid', now(), now(), now());
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f401","role":"authenticated"}', true);
SELECT public.brizu_criar_empresa('Loja E 1900', 'loja-e-1900', ARRAY['salao']) AS loja \gset
RESET ROLE;
SET LOCAL session_replication_role = replica;
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (:'loja', '00000000-0000-4000-8000-00000000f402', 'manager');
INSERT INTO public.clients (id, shop_id, name, phone) VALUES
  ('00000000-0000-4000-8000-00000000f410', :'loja', 'Fica', '5511900001910'),
  ('00000000-0000-4000-8000-00000000f411', :'loja', 'Revoga', '5511900001911'),
  ('00000000-0000-4000-8000-00000000f412', :'loja', 'Recon', '5511900001912'),
  ('00000000-0000-4000-8000-00000000f413', :'loja', 'Falha', '5511900001913'),
  ('00000000-0000-4000-8000-00000000f414', :'loja', 'Incerto', '5511900001914');
INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at, created_at, origem, actor_user_id)
SELECT :'loja', c.id, 'marketing', 'termo', '1', 'accepted', now() - interval '3 days', now() - interval '3 days', 'app', c.id
  FROM public.clients c WHERE c.shop_id = :'loja';
-- cada aceite é da conta do próprio cliente, com o telefone da ficha confirmado
-- (a regra de envio confere isso; 20261124002800)
INSERT INTO auth.users (id, instance_id, aud, role, email, phone, phone_confirmed_at, created_at, updated_at)
SELECT c.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'conta-' || c.id || '@teste.invalid', '55' || private.brizu_cadastro_fone_nacional(c.phone),
       now(), now(), now()
  FROM public.clients c
 WHERE c.id IN (SELECT client_id FROM public.client_consents WHERE origem = 'app' AND status = 'accepted')
   AND private.brizu_cadastro_fone_nacional(c.phone) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = c.id);
INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor)
SELECT u.id, 'phone', private.brizu_cadastro_fone_da_conta(u.phone)
  FROM public.clients c JOIN auth.users u ON u.id = c.id
 WHERE c.id IN (SELECT client_id FROM public.client_consents WHERE origem = 'app' AND status = 'accepted')
   AND private.brizu_cadastro_fone_da_conta(u.phone) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_prova_canal p
                    WHERE p.user_id = u.id AND p.canal = 'phone');
UPDATE public.clients SET auth_user_id = id
 WHERE auth_user_id IS NULL
   AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = clients.id)
   AND id IN (SELECT client_id FROM public.client_consents WHERE origem = 'app' AND status = 'accepted');
INSERT INTO public.whatsapp_campaigns (id, shop_id, name, message, status, created_by) VALUES
  ('00000000-0000-4000-8000-00000000f420', :'loja', 'Promo E', 'Promo de dezembro', 'draft', '00000000-0000-4000-8000-00000000f401');
SET LOCAL session_replication_role = origin;

-- ACL das RPCs de entrega e da reconciliação
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.dz23_begin_whatsapp_campaign_delivery(uuid,uuid,uuid,boolean)',
    'public.dz23_ack_whatsapp_campaign_delivery(uuid,uuid,text)',
    'public.dz23_fail_whatsapp_campaign_delivery(uuid,uuid,text)',
    'public.dz23_mark_whatsapp_campaign_delivery_uncertain(uuid,uuid,text)',
    'public.brizu_reconciliar_campanhas_whatsapp(integer)',
    'public.brizu_whatsapp_liberar_incerto(uuid,text,text)'] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'só o servidor pode executar %', f;
    END IF;
  END LOOP;
END $$;

-- a gerente dispara: os cinco entram na fila
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f402","role":"authenticated"}', true);
SELECT queued_count AS fila FROM public.dz23_start_whatsapp_campaign('00000000-0000-4000-8000-00000000f420') \gset
RESET ROLE;
SELECT CASE WHEN :'fila' = '5' THEN 'ok' ELSE (1 / (SELECT count(*) FROM pg_catalog.pg_class WHERE false))::text END AS cinco_na_fila;

-- 'Revoga' revoga DEPOIS de entrar na fila
INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, revoked_at, created_at)
VALUES (:'loja', '00000000-0000-4000-8000-00000000f411', 'marketing', 'termo', 'v1', 'revoked', now(), now() + interval '1 second');

-- ids de destinatário e de evento de cada cliente
CREATE TEMP TABLE dest ON COMMIT DROP AS
SELECT c.name AS nome, r.id AS rid, r.outbox_event_id AS oid
  FROM public.whatsapp_campaign_recipients r JOIN public.clients c ON c.id = r.client_id
 WHERE r.campaign_id = '00000000-0000-4000-8000-00000000f420';
GRANT SELECT ON dest TO service_role;
-- o outbox reserva os eventos (como claim_outbox_events faria)
UPDATE public.outbox_events
   SET status = 'PROCESSING', claim_token = '00000000-0000-4000-8000-00000000f4c1',
       claimed_at = now(), lease_expires_at = now() + interval '2 minutes'
 WHERE id IN (SELECT oid FROM dest);

SET LOCAL ROLE service_role;
SELECT count(*) AS pre_revoga FROM dest d, public.dz23_begin_whatsapp_campaign_delivery(d.rid, d.oid, '00000000-0000-4000-8000-00000000f4c1', true) WHERE d.nome = 'Revoga' \gset
SELECT count(*) AS ini_revoga FROM dest d, public.dz23_begin_whatsapp_campaign_delivery(d.rid, d.oid, '00000000-0000-4000-8000-00000000f4c1', false) WHERE d.nome = 'Revoga' \gset
SELECT string_agg(b.phone || '|' || b.message, ',') AS alvo FROM dest d, public.dz23_begin_whatsapp_campaign_delivery(d.rid, d.oid, '00000000-0000-4000-8000-00000000f4c1', false) b WHERE d.nome = 'Fica' \gset
-- 'Recon', 'Falha' e 'Incerto' também começam
SELECT count(*) AS iniciados FROM dest d, public.dz23_begin_whatsapp_campaign_delivery(d.rid, d.oid, '00000000-0000-4000-8000-00000000f4c1', false) WHERE d.nome IN ('Recon', 'Falha', 'Incerto') \gset
RESET ROLE;

DO $$
DECLARE v text;
BEGIN
  SELECT status || '|' || coalesce(error, '') INTO v FROM public.whatsapp_campaign_recipients
   WHERE client_id = '00000000-0000-4000-8000-00000000f411';
  IF v IS DISTINCT FROM 'skipped|marketing_consent_not_active_at_dispatch' THEN
    RAISE EXCEPTION 'quem revogou devia virar skipped no envio; ficou %', v;
  END IF;
  IF (SELECT o.delivery_started_at IS NOT NULL FROM public.outbox_events o JOIN dest d ON d.oid = o.id WHERE d.nome = 'Revoga') THEN
    RAISE EXCEPTION 'quem revogou não pode marcar início de envio';
  END IF;
END $$;
SELECT CASE WHEN :'pre_revoga' = '0' AND :'ini_revoga' = '0' AND :'alvo' = '5511900001910|Promo de dezembro' AND :'iniciados' = '3'
  THEN 'ok' ELSE (1 / (SELECT count(*) FROM pg_catalog.pg_class WHERE false))::text END AS revogado_nao_sai;

-- um segundo início com o mesmo claim é recusado (o envio começa uma vez)
SET LOCAL ROLE service_role;
DO $$
BEGIN
  PERFORM public.dz23_begin_whatsapp_campaign_delivery(d.rid, d.oid, '00000000-0000-4000-8000-00000000f4c1', false)
     FROM dest d WHERE d.nome = 'Fica';
  RAISE EXCEPTION 'um segundo início devia ser recusado';
EXCEPTION WHEN object_not_in_prerequisite_state THEN
  NULL;
END $$;
-- 'Fica': recibo pelo ack
SELECT public.dz23_ack_whatsapp_campaign_delivery(d.rid, d.oid, 'wamid.E1') AS ack FROM dest d WHERE d.nome = 'Fica' \gset
RESET ROLE;

-- o worker caiu depois do envio de 'Recon' e da recusa de 'Falha', e com
-- 'Incerto' sem desfecho: só a trava do hub registrou; a reserva do outbox vence
INSERT INTO private.whatsapp_envios (shop_id, external_id, situacao, provider_message_id, motivo)
SELECT :'loja', 'campaign-recipient:' || d.rid,
       CASE d.nome WHEN 'Recon' THEN 'enviado' WHEN 'Falha' THEN 'falhou' ELSE 'incerto' END,
       CASE d.nome WHEN 'Recon' THEN 'wamid.R1' END,
       CASE d.nome WHEN 'Falha' THEN 'whatsapp_meta_recusou' WHEN 'Incerto' THEN 'whatsapp_evolution_send_error' END
  FROM dest d WHERE d.nome IN ('Recon', 'Falha', 'Incerto');
UPDATE public.outbox_events SET lease_expires_at = now() - interval '1 minute'
 WHERE id IN (SELECT oid FROM dest WHERE nome IN ('Recon', 'Falha', 'Incerto'));

SET LOCAL ROLE service_role;
SELECT public.brizu_reconciliar_campanhas_whatsapp(100) AS fechadas1 \gset
SELECT public.brizu_reconciliar_campanhas_whatsapp(100) AS fechadas_repetir \gset
RESET ROLE;

DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(d.nome || '=' || r.status || '/' || coalesce(r.external_id, '-') || '/' || o.status::text, ', ' ORDER BY d.nome)
    INTO v
    FROM dest d
    JOIN public.whatsapp_campaign_recipients r ON r.id = d.rid
    JOIN public.outbox_events o ON o.id = d.oid
   WHERE d.nome IN ('Recon', 'Falha', 'Incerto');
  IF v IS DISTINCT FROM 'Falha=processing/-/PENDING, Incerto=processing/-/PROCESSING, Recon=sent/wamid.R1/DELIVERED' THEN
    RAISE EXCEPTION 'reconciliação inesperada: %', v;
  END IF;
  SELECT status INTO v FROM public.whatsapp_campaigns WHERE id = '00000000-0000-4000-8000-00000000f420';
  IF v <> 'sending' THEN RAISE EXCEPTION 'com um incerto, a campanha segue enviando; está %', v; END IF;
END $$;
SELECT CASE WHEN :'fechadas1' = '2' AND :'fechadas_repetir' = '0'
  THEN 'ok' ELSE (1 / (SELECT count(*) FROM pg_catalog.pg_class WHERE false))::text END AS reconciliou_dois;

-- liberação manual do incerto (sem motivo é recusada) e nova reconciliação
SET LOCAL ROLE service_role;
DO $$
BEGIN
  PERFORM public.brizu_whatsapp_liberar_incerto(
    (SELECT shop_id FROM public.whatsapp_campaign_recipients r JOIN dest d ON d.rid = r.id WHERE d.nome = 'Incerto'),
    'campaign-recipient:' || (SELECT rid FROM dest WHERE nome = 'Incerto'), '  ');
  RAISE EXCEPTION 'liberar sem motivo devia ser recusado';
EXCEPTION WHEN invalid_parameter_value THEN NULL;
END $$;
SELECT public.brizu_whatsapp_liberar_incerto(:'loja', 'campaign-recipient:' || d.rid, 'conferido no WhatsApp: não saiu') AS liberou FROM dest d WHERE d.nome = 'Incerto' \gset
SELECT public.brizu_reconciliar_campanhas_whatsapp(100) AS fechadas2 \gset
RESET ROLE;

DO $$
DECLARE v text;
BEGIN
  SELECT r.status || '|' || o.status::text INTO v FROM dest d
    JOIN public.whatsapp_campaign_recipients r ON r.id = d.rid
    JOIN public.outbox_events o ON o.id = d.oid WHERE d.nome = 'Incerto';
  IF v IS DISTINCT FROM 'processing|PENDING' THEN RAISE EXCEPTION 'incerto liberado devia voltar à fila; ficou %', v; END IF;
  SELECT status INTO v FROM public.whatsapp_campaigns
   WHERE id = '00000000-0000-4000-8000-00000000f420';
  IF v IS DISTINCT FROM 'sending' THEN RAISE EXCEPTION 'com entregas de volta à fila, a campanha segue enviando; ficou %', v; END IF;
END $$;
SELECT CASE WHEN :'liberou' = 't' AND :'fechadas2' = '1'
  THEN 'ok' ELSE (1 / (SELECT count(*) FROM pg_catalog.pg_class WHERE false))::text END AS liberacao_manual;

DO $$ BEGIN RAISE NOTICE 'entrega de campanha com consentimento no envio e reconciliação OK'; END $$;
ROLLBACK;
