-- 1.274 (migração 20261124003535): prazo de guarda das filas de eventos.
--   * entregue ou morto há mais de 90 dias sai; o recente, o pendente, o com atendimento por passar e a campanha sem
--     desfecho ficam;
--   * a falha parada vira morta; a morta perde o conteúdo aos 30 dias e fica a linha;
--   * o evento conciliado fica, sem conteúdo, e a conciliação continua lá;
--   * o parado há mais de 90 dias vira uma linha na trilha, uma por dia;
--   * a exclusão da pessoa continua funcionando depois de os eventos sumirem;
--   * a API não executa as funções novas.
-- Roda como supabase_admin, numa transação, e DESFAZ tudo (ROLLBACK):
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _o_que text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _o_que; END IF;
END $f$;
CREATE FUNCTION pg_temp.id(_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$
  SELECT ('00000000-0000-4000-8000-00000353' || lpad(_n::text, 4, '0'))::uuid
$f$;
-- evento com uma linha de fila, criado há _dias, na situação pedida
CREATE FUNCTION pg_temp.envio(_n integer, _dias integer, _situacao text, _atendimento uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql AS $f$
DECLARE
  v_quando timestamptz := now() - make_interval(days => _dias);
  v_dado jsonb := jsonb_build_object('message_id', pg_temp.id(_n), 'to', '5561900003535', 'text', 'SEGREDO');
BEGIN
  INSERT INTO public.domain_events (id, tenant_id, aggregate_type, aggregate_id, event_type, payload, created_at)
  VALUES (pg_temp.id(_n), pg_temp.id(10), CASE WHEN _atendimento IS NULL THEN 'whatsapp_message' ELSE 'appointment' END,
          coalesce(_atendimento, pg_temp.id(_n)), 'WHATSAPP_REPLY_REQUESTED', v_dado, v_quando);
  INSERT INTO public.outbox_events
    (id, tenant_id, event_id, event_type, aggregate_id, channel, status, payload, created_at, processed_at)
  VALUES (pg_temp.id(_n + 5000), pg_temp.id(10), pg_temp.id(_n), 'WHATSAPP_REPLY_REQUESTED', pg_temp.id(_n), 'whatsapp',
          _situacao::public.outbox_status, v_dado, v_quando,
          CASE WHEN _situacao IN ('DELIVERED', 'DEAD_LETTER') THEN v_quando END);
END $f$;
CREATE FUNCTION pg_temp.existe(_n integer) RETURNS boolean LANGUAGE sql AS
  'SELECT EXISTS (SELECT 1 FROM public.domain_events WHERE id = pg_temp.id(_n))';

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES (pg_temp.id(1), 'dona-3535@teste.invalid');
INSERT INTO public.shops (ramos, id, owner_id, name, slug)
VALUES (ARRAY['barbearia'], pg_temp.id(10), pg_temp.id(1), 'Prova 3535', 'prova-3535');
INSERT INTO public.clients (id, shop_id, name, phone) VALUES (pg_temp.id(20), pg_temp.id(10), 'Prova 3535', '61981113535');
INSERT INTO public.professionals (id, shop_id, name) VALUES (pg_temp.id(31), pg_temp.id(10), 'Prova');
INSERT INTO public.services (id, shop_id, name) VALUES (pg_temp.id(32), pg_temp.id(10), 'Prova');
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status) VALUES
  (pg_temp.id(30), pg_temp.id(10), pg_temp.id(31), pg_temp.id(32), pg_temp.id(20),
   now() + interval '5 days', now() + interval '5 days 1 hour', 'confirmed');
INSERT INTO public.whatsapp_campaigns (id, shop_id, name, message)
VALUES (pg_temp.id(40), pg_temp.id(10), 'Prova', 'Prova'), (pg_temp.id(43), pg_temp.id(10), 'Prova 2', 'Prova');
INSERT INTO public.whatsapp_campaign_recipients (id, shop_id, campaign_id, client_id, phone, status, outbox_event_id)
VALUES (pg_temp.id(41), pg_temp.id(10), pg_temp.id(40), pg_temp.id(20), '5561981113535', 'processing', pg_temp.id(5107)),
       (pg_temp.id(42), pg_temp.id(10), pg_temp.id(43), pg_temp.id(20), '5561981113535', 'sent', pg_temp.id(5108));
SET LOCAL session_replication_role = origin;

SELECT pg_temp.envio(101, 91, 'DELIVERED');
SELECT pg_temp.envio(102, 89, 'DELIVERED');
SELECT pg_temp.envio(103, 200, 'PENDING');
SELECT pg_temp.envio(104, 200, 'DELIVERED', pg_temp.id(30));
SELECT pg_temp.envio(105, 31, 'DEAD_LETTER');
SELECT pg_temp.envio(106, 31, 'FAILED');
SELECT pg_temp.envio(107, 200, 'DELIVERED');
SELECT pg_temp.envio(108, 200, 'DELIVERED');
SELECT pg_temp.envio(109, 29, 'DEAD_LETTER');
SELECT pg_temp.envio(110, 91, 'DEAD_LETTER');
-- outro canal do evento 112 ainda pendente
SELECT pg_temp.envio(112, 31, 'DEAD_LETTER');
INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
VALUES (pg_temp.id(10), pg_temp.id(112), 'WHATSAPP_REPLY_REQUESTED', pg_temp.id(112), 'push', 'PENDING', '{}');
-- identificadores que não são uuid: o número do WhatsApp, texto livre e o id do provedor
SELECT pg_temp.envio(113, 31, 'DEAD_LETTER');
UPDATE public.outbox_events SET payload = jsonb_build_object('wa_id', '5561981113535', 'client_id', 'Maria Teste',
  'message_id', 'wamid.HBgNNTU2MTk4MTExMzUzNQ', 'conversation_id', pg_temp.id(113)) WHERE id = pg_temp.id(5113);
-- o gatilho da 003369 pode já ter tirado telefone e texto: aqui o que se prova é o descarte
UPDATE public.outbox_events SET payload = payload || '{"text": "SEGREDO"}', last_error = 'erro com 61981113535'
 WHERE tenant_id = pg_temp.id(10);
UPDATE public.domain_events SET payload = payload || '{"text": "SEGREDO"}' WHERE tenant_id = pg_temp.id(10);
INSERT INTO public.dead_letter_events (tenant_id, outbox_event_id, event_type, payload, error, attempt_count)
VALUES (pg_temp.id(10), pg_temp.id(5105), 'WHATSAPP_REPLY_REQUESTED', '{"to": "5561900003535"}', 'SEGREDO', 5);
SET LOCAL session_replication_role = replica;
INSERT INTO public.whatsapp_campaign_delivery_reconciliations
  (shop_id, campaign_id, recipient_id, outbox_event_id, resolution, evidence, resolved_by, created_at)
VALUES (pg_temp.id(10), pg_temp.id(43), pg_temp.id(42), pg_temp.id(5108), 'sent', 'conferido no aparelho', pg_temp.id(1),
  now() - interval '12 months' + interval '1 day');
INSERT INTO public.whatsapp_campaign_delivery_reconciliations
  (shop_id, campaign_id, recipient_id, outbox_event_id, resolution, provider_reference, evidence, resolved_by, created_at)
VALUES (pg_temp.id(10), pg_temp.id(43), pg_temp.id(42), pg_temp.id(5108), 'sent', 'wamid.HBgNNTU2MTk4',
  'Falei com Maria no 61981113535', pg_temp.id(1), now() - interval '13 months');
SET LOCAL session_replication_role = origin;

DO $$
DECLARE
  v_r jsonb := private.brizu_descartar_vencidos();
BEGIN
  PERFORM pg_temp.confere(v_r -> 'falhas' = '{}'::jsonb, 'descarte sem falha: ' || v_r::text);
  PERFORM private.brizu_descartar_vencidos();
  PERFORM pg_temp.confere(NOT pg_temp.existe(101) AND NOT pg_temp.existe(110), 'o vencido sai');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.outbox_events WHERE id = pg_temp.id(5101)), 'a fila desce junto');
  PERFORM pg_temp.confere(pg_temp.existe(102), 'o entregue há 89 dias fica');
  PERFORM pg_temp.confere(pg_temp.existe(103), 'o pendente não some');
  PERFORM pg_temp.confere(pg_temp.existe(104), 'atendimento por passar segura o evento');
  PERFORM pg_temp.confere(pg_temp.existe(107), 'campanha sem desfecho segura o evento');
  PERFORM pg_temp.confere((SELECT status = 'DEAD_LETTER' FROM public.outbox_events WHERE id = pg_temp.id(5106)),
    'falha parada vira morta');
  PERFORM pg_temp.confere(
    (SELECT payload = jsonb_build_object('message_id', pg_temp.id(105)) AND last_error IS NULL
       FROM public.outbox_events WHERE id = pg_temp.id(5105))
    AND (SELECT NOT payload ? 'text' AND NOT payload ? 'to' FROM public.domain_events WHERE id = pg_temp.id(105))
    AND (SELECT payload = '{}'::jsonb AND error IS NULL
           FROM public.dead_letter_events WHERE outbox_event_id = pg_temp.id(5105)),
    'a morta de 31 dias perde o conteúdo nas três cópias e fica a linha');
  PERFORM pg_temp.confere((SELECT NOT payload ? 'text' FROM public.outbox_events WHERE id = pg_temp.id(5112))
    AND (SELECT payload ? 'text' FROM public.domain_events WHERE id = pg_temp.id(112)),
    'a linha morta perde no prazo; o evento espera o canal pendente');
  PERFORM pg_temp.confere((SELECT payload ? 'text' FROM public.outbox_events WHERE id = pg_temp.id(5109)),
    'a morta de 29 dias ainda guarda');
  PERFORM pg_temp.confere(
    pg_temp.existe(108)
    AND (SELECT NOT payload ? 'text' AND payload ? 'message_id' FROM public.domain_events WHERE id = pg_temp.id(108))
    AND EXISTS (SELECT 1 FROM public.whatsapp_campaign_delivery_reconciliations WHERE outbox_event_id = pg_temp.id(5108)),
    'o conciliado fica sem conteúdo, com a trilha');
  PERFORM pg_temp.confere((SELECT payload = jsonb_build_object('conversation_id', pg_temp.id(113))
    FROM public.outbox_events WHERE id = pg_temp.id(5113)), 'só o que tem forma de uuid sobra');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.whatsapp_campaign_delivery_reconciliations
     WHERE outbox_event_id = pg_temp.id(5108) AND created_at < now() - interval '12 months' AND provider_reference IS NULL
       AND evidence = 'texto retirado pelo prazo' AND resolved_by = pg_temp.id(1) AND resolution = 'sent')
    AND EXISTS (SELECT 1 FROM public.whatsapp_campaign_delivery_reconciliations
     WHERE outbox_event_id = pg_temp.id(5108) AND evidence = 'conferido no aparelho'),
    'o texto da conciliação sai em 12 meses; um dia antes ainda guarda');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.platform_audit_log
    WHERE action = 'lgpd.descarte.fila_parada') = 1, 'o parado vira uma linha só');
END $$;

-- o titular pede a exclusão depois de os eventos terem sumido
DO $$
DECLARE v_pedido uuid;
BEGIN
  INSERT INTO public.lgpd_pedidos_titular (user_id, shop_id, client_id, loja_nome, prazo_em)
  VALUES (pg_temp.id(1), pg_temp.id(10), pg_temp.id(20), 'Prova 3535', now() + interval '15 days') RETURNING id INTO v_pedido;
  UPDATE public.appointments SET status = 'canceled' WHERE id = pg_temp.id(30);
  PERFORM pg_temp.confere(public.lgpd_anonimizar_ficha(pg_temp.id(1), v_pedido)->>'situacao' = 'anonimizado',
    'a ficha é anonimizada mesmo sem os eventos');
END $$;

-- o prazo menor das mensagens (003369, 7 dias) continua valendo com o descarte ligado
DO $$
BEGIN
  IF to_regprocedure('public.brizu_limpar_conteudo_dos_envios(integer)') IS NULL THEN
    RAISE NOTICE 'sem a 003369 nesta base: o prazo de 7 dias não foi provado aqui';
    RETURN;
  END IF;
  PERFORM pg_temp.envio(111, 8, 'FAILED');
  PERFORM private.brizu_descartar_vencidos();
  EXECUTE 'SELECT public.brizu_limpar_conteudo_dos_envios(5000)';
  PERFORM pg_temp.confere((SELECT NOT payload ?| ARRAY['to', 'text'] FROM public.outbox_events
     WHERE id = pg_temp.id(5111)), 'a falha de 8 dias perde o conteúdo pelo prazo de 7');
END $$;

DO $$
DECLARE v_papel text;
BEGIN
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege(v_papel, 'private.brizu_podar_filas(integer)', 'EXECUTE'),
      v_papel || ' não executa a poda');
  END LOOP;
END $$;
ROLLBACK;
