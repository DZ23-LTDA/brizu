-- Prova da cota de mensageria no claim do outbox (migração 20261124002660), com
-- dados criados nesta transação e desfeitos no fim (ROLLBACK):
--   1. fila cheia de eventos ANTIGOS elegíveis de google_sync e UM evento de mídia
--      do whatsapp criado agora: a primeira reivindicação (lote de 10) tem de
--      trazer o do whatsapp, e os 9 google_sync mais antigos, em ordem de criação;
--   2. evento do whatsapp com next_attempt_at no FUTURO, mesmo o mais antigo,
--      nunca é reivindicado (fila 2);
--   3. (sem número: a asserção 3 foi a que acusava a fila vácua; ver fila 5)
--   4. sem inanição: com backlog contínuo de mensageria (20 whatsapp antigos),
--      o lote de 10 leva 7 da mensageria e deixa 3 vagas para google_sync;
--      com lote de 2, o google_sync ainda pega uma vaga (fila 4 e 6);
--   5. o lote devolve exatamente p_batch_size linhas com fila cheia;
--   6. lote pequeno (2) com backlog de mensageria: o google_sync ainda pega vaga;
--   7. (migração 20261124002670) a recuperação de campanha com lease vencido é
--      reivindicada, e a de lease ainda válido, não.
-- Antes da migração, a asserção 1 FALHA (o lote vem todo de google_sync): é a
-- prova do defeito. Roda como supabase_admin, como os outros tests/sql.
BEGIN;

-- o banco local é compartilhado: os pendentes e as reservas de campanha de OUTROS
-- tenants saem da disputa do lote nesta transação (o ROLLBACK desfaz as marcas)
UPDATE public.outbox_events SET next_attempt_at = 'infinity'::timestamptz
 WHERE status = 'PENDING' AND tenant_id <> 'f0000000-0000-4000-8000-00000000fa01';
UPDATE public.outbox_events SET lease_expires_at = 'infinity'::timestamptz
 WHERE status = 'PROCESSING' AND tenant_id <> 'f0000000-0000-4000-8000-00000000fa01';

DO $fila$
DECLARE
  v_tenant constant uuid := 'f0000000-0000-4000-8000-00000000fa01';
  v_tenant_b constant uuid := 'f0000000-0000-4000-8000-00000000fa02';
  v_do_whatsapp int;
  v_futuro_reivindicado int;
  v_total int;
  v_google_lote1 uuid[];
  v_google_esperado uuid[];
  v_msg_b int;
  v_google_b int;
BEGIN
  -- os tenants de teste são fixos: se já tiverem linhas, o teste não roda sobre dado alheio
  IF EXISTS (SELECT 1 FROM public.outbox_events WHERE tenant_id IN (v_tenant, v_tenant_b))
     OR EXISTS (SELECT 1 FROM public.domain_events WHERE tenant_id IN (v_tenant, v_tenant_b)) THEN
    RAISE EXCEPTION 'fila: os tenants de teste já têm linhas; nada foi testado';
  END IF;
  -- ===== cenário A: 60 google_sync antigos + 1 whatsapp novo + 1 whatsapp com futuro
  INSERT INTO public.domain_events (id, tenant_id, aggregate_type, aggregate_id, event_type, payload, created_at)
  SELECT gen_random_uuid(), v_tenant, 'appointment', gen_random_uuid(), 'APPOINTMENT_CREATED', '{}'::jsonb,
         now() - interval '2 days' + (n * interval '1 second')
    FROM generate_series(1, 60) AS n;

  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload, created_at)
  SELECT v_tenant, d.id, d.event_type, d.aggregate_id, 'google_sync', 'PENDING', '{}'::jsonb, d.created_at
    FROM public.domain_events d
   WHERE d.tenant_id = v_tenant AND d.event_type = 'APPOINTMENT_CREATED';

  INSERT INTO public.domain_events (id, tenant_id, aggregate_type, aggregate_id, event_type, payload, created_at)
  VALUES ('f0000000-0000-4000-8000-00000000f001', v_tenant, 'whatsapp_message', 'f0000000-0000-4000-8000-00000000f101',
          'WHATSAPP_REPLY_REQUESTED', '{"kind":"media"}'::jsonb, now());
  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload, created_at)
  VALUES (v_tenant, 'f0000000-0000-4000-8000-00000000f001', 'WHATSAPP_REPLY_REQUESTED',
          'f0000000-0000-4000-8000-00000000f101', 'whatsapp', 'PENDING', '{"kind":"media"}'::jsonb, now());

  INSERT INTO public.domain_events (id, tenant_id, aggregate_type, aggregate_id, event_type, payload, created_at)
  VALUES ('f0000000-0000-4000-8000-00000000f002', v_tenant, 'whatsapp_message', 'f0000000-0000-4000-8000-00000000f102',
          'WHATSAPP_REPLY_REQUESTED', '{"kind":"media"}'::jsonb, now() - interval '3 days');
  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload, created_at, next_attempt_at)
  VALUES (v_tenant, 'f0000000-0000-4000-8000-00000000f002', 'WHATSAPP_REPLY_REQUESTED',
          'f0000000-0000-4000-8000-00000000f102', 'whatsapp', 'PENDING', '{"kind":"media"}'::jsonb,
          now() - interval '3 days', now() + interval '1 hour');

  -- 1) primeira reivindicação, lote de 10: a mídia nova está nela, e os 9 google_sync
  --    são os 9 mais antigos (ids da própria outbox, na ordem de criação)
  SELECT count(*) FILTER (WHERE o.channel = 'whatsapp'),
         array_agg(o.event_id ORDER BY o.created_at, o.id) FILTER (WHERE o.channel = 'google_sync')
    INTO v_do_whatsapp, v_google_lote1
    FROM public.claim_outbox_events(10) o
   WHERE o.tenant_id = v_tenant;
  IF coalesce(v_do_whatsapp, 0) <> 1 THEN
    RAISE EXCEPTION 'fila: o evento de mensageria novo NÃO foi reivindicado na primeira volta';
  END IF;
  SELECT array_agg(s.event_id ORDER BY s.created_at, s.id) INTO v_google_esperado
    FROM (SELECT o.event_id, o.created_at, o.id FROM public.outbox_events o
           WHERE o.tenant_id = v_tenant AND o.channel = 'google_sync'
           ORDER BY o.created_at, o.id LIMIT 9) s;
  IF v_google_lote1 IS DISTINCT FROM v_google_esperado THEN
    RAISE EXCEPTION 'fila: os google_sync do lote não são os 9 mais antigos, em ordem de criação';
  END IF;
  RAISE NOTICE 'fila 1 ok: mensageria nova na primeira volta; google_sync em ordem de criação';

  -- 2) o evento com próxima tentativa no futuro nunca é reivindicado
  SELECT count(*) INTO v_futuro_reivindicado
    FROM public.claim_outbox_events(100) o
   WHERE o.tenant_id = v_tenant AND o.event_id = 'f0000000-0000-4000-8000-00000000f002';
  IF v_futuro_reivindicado <> 0 THEN
    RAISE EXCEPTION 'fila: evento com next_attempt_at no futuro foi reivindicado';
  END IF;
  RAISE NOTICE 'fila 2 ok: evento com próxima tentativa no futuro fica fora do lote';

  -- ===== cenário B: backlog contínuo de mensageria (sem as linhas do cenário A)
  UPDATE public.outbox_events SET next_attempt_at = 'infinity'::timestamptz
   WHERE status = 'PENDING' AND tenant_id = v_tenant;

  INSERT INTO public.domain_events (id, tenant_id, aggregate_type, aggregate_id, event_type, payload, created_at)
  SELECT gen_random_uuid(), v_tenant_b, 'whatsapp_message', gen_random_uuid(), 'WHATSAPP_REPLY_REQUESTED',
         '{"kind":"media"}'::jsonb, now() - interval '1 day' + (n * interval '1 second')
    FROM generate_series(1, 20) AS n;
  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload, created_at)
  SELECT v_tenant_b, d.id, d.event_type, d.aggregate_id, 'whatsapp', 'PENDING', '{}'::jsonb, d.created_at
    FROM public.domain_events d
   WHERE d.tenant_id = v_tenant_b;
  INSERT INTO public.domain_events (id, tenant_id, aggregate_type, aggregate_id, event_type, payload, created_at)
  SELECT gen_random_uuid(), v_tenant_b, 'appointment', gen_random_uuid(), 'APPOINTMENT_CREATED', '{}'::jsonb,
         now() - interval '1 day' + (n * interval '1 second')
    FROM generate_series(1, 20) AS n;
  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload, created_at)
  SELECT v_tenant_b, d.id, d.event_type, d.aggregate_id, 'google_sync', 'PENDING', '{}'::jsonb, d.created_at
    FROM public.domain_events d
   WHERE d.tenant_id = v_tenant_b AND d.event_type = 'APPOINTMENT_CREATED';

  -- 4) lote de 10 com 20 mensagens e 20 google_sync: 7 da mensageria, 3 do google_sync
  SELECT count(*) FILTER (WHERE o.channel IN ('whatsapp')),
         count(*) FILTER (WHERE o.channel = 'google_sync')
    INTO v_msg_b, v_google_b
    FROM public.claim_outbox_events(10) o
   WHERE o.tenant_id = v_tenant_b;
  IF v_msg_b <> 7 OR v_google_b <> 3 THEN
    RAISE EXCEPTION 'fila: com backlog de mensageria, o lote de 10 deveria levar 7 whatsapp e 3 google_sync (levou % e %)', v_msg_b, v_google_b;
  END IF;
  RAISE NOTICE 'fila 4 ok: backlog de mensageria não deixa google_sync sem vaga';

  -- 5) o lote respeita p_batch_size, com a fila ainda cheia (13 whatsapp e 17 google_sync)
  SELECT count(*) INTO v_total FROM public.claim_outbox_events(3) o WHERE o.tenant_id = v_tenant_b;
  IF v_total <> 3 THEN
    RAISE EXCEPTION 'fila: o lote de 3, com fila cheia, devolveu % linhas', v_total;
  END IF;
  RAISE NOTICE 'fila 5 ok: o lote respeita p_batch_size com fila cheia';

  -- 6) lote pequeno (2) com backlog de mensageria: o google_sync ainda pega uma vaga
  SELECT count(*) FILTER (WHERE o.channel = 'google_sync') INTO v_google_b
    FROM public.claim_outbox_events(2) o
   WHERE o.tenant_id = v_tenant_b;
  IF v_google_b < 1 THEN
    RAISE EXCEPTION 'fila: com lote de 2 e backlog de mensageria, o google_sync ficou sem vaga';
  END IF;
  RAISE NOTICE 'fila 6 ok: lote pequeno ainda reserva vaga para google_sync';
END
$fila$;

-- 7) ramo de recuperação de campanha (a 2670 o trata à parte): a PROCESSING com lease
--    vencido é reivindicada de novo; a com lease ainda válido, não
DO $recuperacao$
DECLARE
  v_tenant_c constant uuid := 'f0000000-0000-4000-8000-00000000fa03';
  v_vencido constant uuid := 'f0000000-0000-4000-8000-00000000f301';
  v_futuro constant uuid := 'f0000000-0000-4000-8000-00000000f302';
  v_vencido_n int;
  v_futuro_n int;
BEGIN
  IF EXISTS (SELECT 1 FROM public.outbox_events WHERE tenant_id = v_tenant_c)
     OR EXISTS (SELECT 1 FROM public.domain_events WHERE tenant_id = v_tenant_c) THEN
    RAISE EXCEPTION 'fila: o tenant de teste fa03 já tem linhas; nada foi testado';
  END IF;
  INSERT INTO public.domain_events (id, tenant_id, aggregate_type, aggregate_id, event_type, payload, created_at)
  VALUES (v_vencido, v_tenant_c, 'whatsapp_message', v_vencido, 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED', '{}'::jsonb, now()),
         (v_futuro, v_tenant_c, 'whatsapp_message', v_futuro, 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED', '{}'::jsonb, now());
  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload,
                                    created_at, delivery_started_at, lease_expires_at)
  VALUES (v_tenant_c, v_vencido, 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED', v_vencido, 'whatsapp', 'PROCESSING',
          '{}'::jsonb, now() - interval '1 day', NULL, now() - interval '1 minute'),
         (v_tenant_c, v_futuro, 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED', v_futuro, 'whatsapp', 'PROCESSING',
          '{}'::jsonb, now() - interval '1 day', NULL, now() + interval '1 minute');

  -- uma chamada só: se a linha com lease válido fosse reivindicada, apareceria aqui
  SELECT count(*) FILTER (WHERE o.event_id = v_vencido), count(*) FILTER (WHERE o.event_id = v_futuro)
    INTO v_vencido_n, v_futuro_n
    FROM public.claim_outbox_events(100) o
   WHERE o.tenant_id = v_tenant_c;
  IF v_vencido_n <> 1 THEN
    RAISE EXCEPTION 'fila: recuperação de campanha com lease vencido não foi reivindicada (%)', v_vencido_n;
  END IF;
  IF v_futuro_n <> 0 THEN
    RAISE EXCEPTION 'fila: recuperação de campanha com lease ainda válido foi reivindicada';
  END IF;
  RAISE NOTICE 'fila 7 ok: recuperação de campanha reivindica só o lease vencido';
END
$recuperacao$;

ROLLBACK;
