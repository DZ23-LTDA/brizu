-- Reconciliação das entregas de campanha largadas pelo worker e devolução à
-- fila (migração 20261124001900), pelas RPCs reais:
--   * o claim_outbox_events real devolve o claim_token (o consumidor o repassa);
--   * 'Caiu': começou e o worker caiu ANTES de reservar a trava (sem linha):
--     volta à fila (PENDING, início limpo, tentativa +1) e um novo início vale;
--   * 'Velha': trava 'reservado' há 11 min -> volta à fila; 'Nova': 'reservado'
--     há 2 min -> não mexe;
--   * 'Teto': sem trava e já na 5ª tentativa -> falha (não fica preso);
--   * 'Resolvido': destinatário já 'sent' com o evento preso -> o evento fecha;
--   * 'Incerto24' e 'Enviando24': trava incerta / enviando há mais de 24 h ->
--     o destinatário falha (sem_confirmacao_do_provedor), sem reenvio;
--     'Incerto1h' (1 h) -> não mexe;
--   * o início da entrega devolve o shop_id da loja (o consumidor o confere);
--   * devolver à fila (consumidor, envio que não saiu): limpa o início
--     ('devolvido') e, no teto, falha o destinatário ('falhou').
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-00000000f501', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-1900r@teste.invalid', now(), now(), now());
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f501","role":"authenticated"}', true);
SELECT public.brizu_criar_empresa('Loja R 1900', 'loja-r-1900', ARRAY['salao']) AS loja \gset
RESET ROLE;
SET LOCAL session_replication_role = replica;
INSERT INTO public.clients (id, shop_id, name, phone) VALUES
  ('00000000-0000-4000-8000-00000000f510', :'loja', 'Caiu', '5511900001920'),
  ('00000000-0000-4000-8000-00000000f511', :'loja', 'Velha', '5511900001921'),
  ('00000000-0000-4000-8000-00000000f512', :'loja', 'Nova', '5511900001922'),
  ('00000000-0000-4000-8000-00000000f513', :'loja', 'Teto', '5511900001923'),
  ('00000000-0000-4000-8000-00000000f514', :'loja', 'Resolvido', '5511900001924'),
  ('00000000-0000-4000-8000-00000000f515', :'loja', 'Devolve', '5511900001925'),
  ('00000000-0000-4000-8000-00000000f516', :'loja', 'DevolveTeto', '5511900001926'),
  ('00000000-0000-4000-8000-00000000f517', :'loja', 'Incerto24', '5511900001927'),
  ('00000000-0000-4000-8000-00000000f518', :'loja', 'Enviando24', '5511900001928'),
  ('00000000-0000-4000-8000-00000000f519', :'loja', 'Incerto1h', '5511900001929');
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
  ('00000000-0000-4000-8000-00000000f520', :'loja', 'Promo R', 'Promo R', 'draft', '00000000-0000-4000-8000-00000000f501');
SET LOCAL session_replication_role = origin;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f501","role":"authenticated"}', true);
SELECT queued_count AS fila FROM public.dz23_start_whatsapp_campaign('00000000-0000-4000-8000-00000000f520') \gset
RESET ROLE;

CREATE TEMP TABLE dest ON COMMIT DROP AS
SELECT c.name AS nome, r.id AS rid, r.outbox_event_id AS oid
  FROM public.whatsapp_campaign_recipients r JOIN public.clients c ON c.id = r.client_id
 WHERE r.campaign_id = '00000000-0000-4000-8000-00000000f520';
GRANT SELECT ON dest TO service_role;

-- os eventos desta prova ficam primeiro na fila; o claim REAL os reserva e
-- devolve o claim_token
UPDATE public.outbox_events SET created_at = '2000-01-01', next_attempt_at = NULL
 WHERE id IN (SELECT oid FROM dest);
SET LOCAL ROLE service_role;
SELECT count(*) AS com_token FROM public.claim_outbox_events(10) c
 WHERE c.id IN (SELECT oid FROM dest) AND c.claim_token IS NOT NULL \gset
-- todos começam a entrega com o token do próprio claim
SELECT count(*) AS iniciados, count(*) FILTER (WHERE b.shop_id = :'loja') AS da_loja FROM dest d
  JOIN public.outbox_events o ON o.id = d.oid,
  LATERAL public.dz23_begin_whatsapp_campaign_delivery(d.rid, d.oid, o.claim_token, false) b \gset
RESET ROLE;
SELECT CASE WHEN :'fila' = '10' AND :'com_token' = '10' AND :'iniciados' = '10' AND :'da_loja' = '10'
  THEN 'ok' ELSE (1 / (SELECT count(*) FROM pg_catalog.pg_class WHERE false))::text END AS claim_real_com_token;

-- estados de queda (como postgres): só a trava ou nada registrou
INSERT INTO private.whatsapp_envios (shop_id, external_id, situacao, reservado_em)
SELECT :'loja', 'campaign-recipient:' || d.rid, 'reservado',
       CASE d.nome WHEN 'Velha' THEN now() - interval '11 minutes' ELSE now() - interval '2 minutes' END
  FROM dest d WHERE d.nome IN ('Velha', 'Nova');
INSERT INTO private.whatsapp_envios (shop_id, external_id, situacao, reservado_em, atualizado_em)
SELECT :'loja', 'campaign-recipient:' || d.rid,
       CASE d.nome WHEN 'Enviando24' THEN 'enviando' ELSE 'incerto' END,
       now() - interval '2 days',
       CASE d.nome WHEN 'Incerto1h' THEN now() - interval '1 hour' ELSE now() - interval '25 hours' END
  FROM dest d WHERE d.nome IN ('Incerto24', 'Enviando24', 'Incerto1h');
UPDATE public.outbox_events SET attempt_count = 4 WHERE id = (SELECT oid FROM dest WHERE nome = 'Teto');
UPDATE public.whatsapp_campaign_recipients SET status = 'sent', external_id = 'wamid.X', sent_at = now()
 WHERE id = (SELECT rid FROM dest WHERE nome = 'Resolvido');
UPDATE public.outbox_events SET lease_expires_at = now() - interval '1 minute'
 WHERE id IN (SELECT oid FROM dest WHERE nome IN ('Caiu', 'Velha', 'Nova', 'Teto', 'Resolvido', 'Incerto24', 'Enviando24', 'Incerto1h'));

SET LOCAL ROLE service_role;
SELECT public.brizu_reconciliar_campanhas_whatsapp(100) AS tratadas \gset
RESET ROLE;

DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(d.nome || '=' || r.status || '/' || o.status::text || '/' || (o.delivery_started_at IS NULL)::text
                    || '/' || o.attempt_count, ', ' ORDER BY d.nome)
    INTO v
    FROM dest d JOIN public.whatsapp_campaign_recipients r ON r.id = d.rid
    JOIN public.outbox_events o ON o.id = d.oid
   WHERE d.nome IN ('Caiu', 'Velha', 'Nova', 'Teto', 'Resolvido', 'Incerto24', 'Enviando24', 'Incerto1h');
  IF v IS DISTINCT FROM
     'Caiu=processing/PENDING/true/1, Enviando24=failed/DELIVERED/false/0, Incerto1h=processing/PROCESSING/false/0, '
     || 'Incerto24=failed/DELIVERED/false/0, Nova=processing/PROCESSING/false/0, '
     || 'Resolvido=sent/DELIVERED/false/0, Teto=failed/DELIVERED/false/4, Velha=processing/PENDING/true/1' THEN
    RAISE EXCEPTION 'reconciliação inesperada: %', v;
  END IF;
END $$;
DO $$
BEGIN
  IF (SELECT error FROM public.whatsapp_campaign_recipients WHERE id = (SELECT rid FROM dest WHERE nome = 'Incerto24'))
     IS DISTINCT FROM 'sem_confirmacao_do_provedor' THEN
    RAISE EXCEPTION 'incerto há 24 h devia falhar com sem_confirmacao_do_provedor';
  END IF;
END $$;
SELECT CASE WHEN :'tratadas' = '6' THEN 'ok' ELSE (1 / (SELECT count(*) FROM pg_catalog.pg_class WHERE false))::text END AS quatro_tratadas;

-- 'Caiu' volta: novo claim e novo início valem (nenhum POST tinha saído)
UPDATE public.outbox_events SET next_attempt_at = NULL WHERE id = (SELECT oid FROM dest WHERE nome = 'Caiu');
SET LOCAL ROLE service_role;
SELECT count(*) AS reclamado FROM public.claim_outbox_events(10) c WHERE c.id = (SELECT oid FROM dest WHERE nome = 'Caiu') \gset
SELECT count(*) AS reinicio FROM dest d JOIN public.outbox_events o ON o.id = d.oid,
  LATERAL public.dz23_begin_whatsapp_campaign_delivery(d.rid, d.oid, o.claim_token, false) b WHERE d.nome = 'Caiu' \gset

-- devolver à fila pelo consumidor: limpa o início; no teto, falha
SELECT public.brizu_campanha_devolver_a_fila(d.rid, d.oid, 'whatsapp_envio_reserva_falhou') AS devolve FROM dest d WHERE d.nome = 'Devolve' \gset
RESET ROLE;
UPDATE public.outbox_events SET attempt_count = 4 WHERE id = (SELECT oid FROM dest WHERE nome = 'DevolveTeto');
SET LOCAL ROLE service_role;
SELECT public.brizu_campanha_devolver_a_fila(d.rid, d.oid, 'whatsapp_meta_limite') AS devolve_teto FROM dest d WHERE d.nome = 'DevolveTeto' \gset
SELECT public.brizu_campanha_devolver_a_fila(d.rid, d.oid, 'x') AS devolve_resolvido FROM dest d WHERE d.nome = 'Resolvido' \gset
RESET ROLE;

DO $$
BEGIN
  IF (SELECT delivery_started_at IS NOT NULL FROM public.outbox_events WHERE id = (SELECT oid FROM dest WHERE nome = 'Devolve')) THEN
    RAISE EXCEPTION 'devolver à fila devia limpar o início';
  END IF;
  IF (SELECT status FROM public.whatsapp_campaign_recipients WHERE id = (SELECT rid FROM dest WHERE nome = 'DevolveTeto')) <> 'failed' THEN
    RAISE EXCEPTION 'no teto, devolver à fila devia falhar o destinatário';
  END IF;
END $$;
SELECT CASE WHEN :'reclamado' = '1' AND :'reinicio' = '1' AND :'devolve' = 'devolvido'
  AND :'devolve_teto' = 'falhou' AND :'devolve_resolvido' = 'nada'
  THEN 'ok' ELSE (1 / (SELECT count(*) FROM pg_catalog.pg_class WHERE false))::text END AS devolucao;

-- ACL
DO $$
BEGIN
  IF has_function_privilege('authenticated', 'public.brizu_campanha_devolver_a_fila(uuid,uuid,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_campanha_devolver_a_fila(uuid,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'devolver à fila é só do servidor';
  END IF;
END $$;

DO $$ BEGIN RAISE NOTICE 'reconciliação e devolução à fila das campanhas OK'; END $$;
ROLLBACK;
