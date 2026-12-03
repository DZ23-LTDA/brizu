BEGIN;

-- Shared contract: keep this migration product-neutral so Barber can mirror it
-- byte-for-byte. Product identity belongs to the signed adapter payload, never
-- to the queue's authorization boundary.

CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_messages_id_conversation_shop_uniq
  ON public.whatsapp_messages (id, conversation_id, shop_id);

CREATE TABLE public.sofia_dispatch_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  message_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  event_type text NOT NULL DEFAULT 'messages.upsert',
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 12,
  next_attempt_at timestamptz DEFAULT now(),
  last_error text,
  lock_token uuid,
  locked_at timestamptz,
  dispatched_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sofia_dispatch_outbox_message_tenant_fkey
    FOREIGN KEY (message_id, conversation_id, shop_id)
    REFERENCES public.whatsapp_messages (id, conversation_id, shop_id)
    ON DELETE CASCADE,
  CONSTRAINT sofia_dispatch_outbox_idempotency_nonempty
    CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 300),
  CONSTRAINT sofia_dispatch_outbox_event_type_check
    CHECK (event_type = 'messages.upsert'),
  CONSTRAINT sofia_dispatch_outbox_payload_object_check
    CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT sofia_dispatch_outbox_status_check
    CHECK (status IN ('pending', 'processing', 'retry', 'succeeded', 'dead')),
  CONSTRAINT sofia_dispatch_outbox_attempts_check
    CHECK (attempts >= 0 AND max_attempts BETWEEN 1 AND 50 AND attempts <= max_attempts),
  CONSTRAINT sofia_dispatch_outbox_lock_check
    CHECK (
      (status = 'processing' AND lock_token IS NOT NULL AND locked_at IS NOT NULL)
      OR
      (status <> 'processing' AND lock_token IS NULL AND locked_at IS NULL)
    ),
  CONSTRAINT sofia_dispatch_outbox_success_check
    CHECK (status <> 'succeeded' OR dispatched_at IS NOT NULL)
);

CREATE UNIQUE INDEX sofia_dispatch_outbox_shop_idempotency_uniq
  ON public.sofia_dispatch_outbox (shop_id, idempotency_key);

CREATE INDEX sofia_dispatch_outbox_due_idx
  ON public.sofia_dispatch_outbox (next_attempt_at, created_at, id)
  WHERE status IN ('pending', 'retry', 'processing');

ALTER TABLE public.sofia_dispatch_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sofia_dispatch_outbox FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.sofia_dispatch_outbox
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.persist_whatsapp_message_with_sofia_outbox(
  p_shop_id uuid,
  p_conversation_id uuid,
  p_direction text,
  p_body text,
  p_media_type text,
  p_media_url text,
  p_external_id text,
  p_status text,
  p_sofia_idempotency_key text DEFAULT NULL,
  p_sofia_payload jsonb DEFAULT NULL
)
RETURNS TABLE (
  message_id uuid,
  message_inserted boolean,
  outbox_id uuid,
  outbox_enqueued boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_message_id uuid;
  v_message_inserted boolean := false;
  v_outbox_id uuid;
  v_outbox_enqueued boolean := false;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.whatsapp_conversations c
     WHERE c.id = p_conversation_id
       AND c.shop_id = p_shop_id
  ) THEN
    RAISE EXCEPTION 'conversation does not belong to shop' USING ERRCODE = '23503';
  END IF;

  INSERT INTO public.whatsapp_messages (
    conversation_id,
    shop_id,
    direction,
    body,
    media_type,
    media_url,
    external_id,
    status
  )
  VALUES (
    p_conversation_id,
    p_shop_id,
    p_direction,
    p_body,
    p_media_type,
    p_media_url,
    p_external_id,
    p_status
  )
  ON CONFLICT (shop_id, external_id) DO NOTHING
  RETURNING id INTO v_message_id;

  v_message_inserted := v_message_id IS NOT NULL;

  IF v_message_id IS NULL THEN
    IF p_external_id IS NULL OR btrim(p_external_id) = '' THEN
      RAISE EXCEPTION 'message insert returned no id without an external id'
        USING ERRCODE = '23502';
    END IF;

    SELECT m.id
      INTO v_message_id
      FROM public.whatsapp_messages m
     WHERE m.shop_id = p_shop_id
       AND m.external_id = p_external_id;

    IF v_message_id IS NULL THEN
      RAISE EXCEPTION 'message replay could not be resolved' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_sofia_payload IS NOT NULL OR p_sofia_idempotency_key IS NOT NULL THEN
    IF p_direction <> 'inbound'
       OR p_external_id IS NULL
       OR btrim(p_external_id) = ''
       OR p_sofia_payload IS NULL
       OR p_sofia_idempotency_key IS NULL
       OR btrim(p_sofia_idempotency_key) = '' THEN
      RAISE EXCEPTION 'invalid Sofia outbox request' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.sofia_dispatch_outbox (
      shop_id,
      conversation_id,
      message_id,
      idempotency_key,
      payload
    )
    VALUES (
      p_shop_id,
      p_conversation_id,
      v_message_id,
      p_sofia_idempotency_key,
      p_sofia_payload
    )
    ON CONFLICT (shop_id, idempotency_key) DO NOTHING
    RETURNING id INTO v_outbox_id;

    v_outbox_enqueued := v_outbox_id IS NOT NULL;

    IF v_outbox_id IS NULL THEN
      SELECT o.id
        INTO v_outbox_id
        FROM public.sofia_dispatch_outbox o
       WHERE o.shop_id = p_shop_id
         AND o.idempotency_key = p_sofia_idempotency_key
         AND o.message_id = v_message_id
         AND o.conversation_id = p_conversation_id;

      IF v_outbox_id IS NULL THEN
        RAISE EXCEPTION 'Sofia idempotency key belongs to another message'
          USING ERRCODE = '23505';
      END IF;
    END IF;
  END IF;

  RETURN QUERY SELECT v_message_id, v_message_inserted, v_outbox_id, v_outbox_enqueued;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_sofia_dispatch_outbox(
  p_batch_size integer DEFAULT 20
)
RETURNS SETOF public.sofia_dispatch_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.sofia_dispatch_outbox
     SET status = 'dead',
         next_attempt_at = NULL,
         last_error = coalesce(last_error, 'worker lease expired after maximum attempts'),
         lock_token = NULL,
         locked_at = NULL,
         updated_at = now()
   WHERE status = 'processing'
     AND locked_at < now() - interval '5 minutes'
     AND attempts >= max_attempts;

  RETURN QUERY
  WITH candidates AS (
    SELECT o.id
      FROM public.sofia_dispatch_outbox o
     WHERE o.attempts < o.max_attempts
       AND (
         (o.status IN ('pending', 'retry') AND coalesce(o.next_attempt_at, now()) <= now())
         OR (o.status = 'processing' AND o.locked_at < now() - interval '5 minutes')
       )
     ORDER BY o.next_attempt_at NULLS FIRST, o.created_at, o.id
     FOR UPDATE SKIP LOCKED
     LIMIT greatest(1, least(coalesce(p_batch_size, 20), 100))
  )
  UPDATE public.sofia_dispatch_outbox o
     SET status = 'processing',
         attempts = o.attempts + 1,
         lock_token = gen_random_uuid(),
         locked_at = now(),
         updated_at = now()
    FROM candidates c
   WHERE o.id = c.id
  RETURNING o.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.complete_sofia_dispatch_outbox(
  p_id uuid,
  p_lock_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_updated integer;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.sofia_dispatch_outbox
     SET status = 'succeeded',
         next_attempt_at = NULL,
         last_error = NULL,
         lock_token = NULL,
         locked_at = NULL,
         dispatched_at = now(),
         updated_at = now()
   WHERE id = p_id
     AND status = 'processing'
     AND lock_token = p_lock_token;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated = 1;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fail_sofia_dispatch_outbox(
  p_id uuid,
  p_lock_token uuid,
  p_error text
)
RETURNS TABLE (status text, next_attempt_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  UPDATE public.sofia_dispatch_outbox o
     SET status = CASE WHEN o.attempts >= o.max_attempts THEN 'dead' ELSE 'retry' END,
         next_attempt_at = CASE
           WHEN o.attempts >= o.max_attempts THEN NULL
           ELSE now() + least(
             interval '1 hour',
             interval '30 seconds' * power(
               2::double precision,
               greatest(o.attempts - 1, 0)::double precision
             )
           )
         END,
         last_error = left(coalesce(nullif(btrim(p_error), ''), 'unknown dispatch failure'), 2000),
         lock_token = NULL,
         locked_at = NULL,
         updated_at = now()
   WHERE o.id = p_id
     AND o.status = 'processing'
     AND o.lock_token = p_lock_token
  RETURNING o.status, o.next_attempt_at;
END;
$function$;

REVOKE ALL ON FUNCTION public.persist_whatsapp_message_with_sofia_outbox(
  uuid, uuid, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_sofia_dispatch_outbox(integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_sofia_dispatch_outbox(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_sofia_dispatch_outbox(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.persist_whatsapp_message_with_sofia_outbox(
  uuid, uuid, text, text, text, text, text, text, text, jsonb
) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_sofia_dispatch_outbox(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_sofia_dispatch_outbox(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_sofia_dispatch_outbox(uuid, uuid, text) TO service_role;

COMMENT ON TABLE public.sofia_dispatch_outbox IS
  'Tenant-scoped durable dispatch queue for Sofia; direct access is denied and service_role RPCs own the lifecycle.';
COMMENT ON FUNCTION public.persist_whatsapp_message_with_sofia_outbox(
  uuid, uuid, text, text, text, text, text, text, text, jsonb
) IS 'Atomically persists one WhatsApp message and its optional Sofia dispatch intent.';

COMMIT;
