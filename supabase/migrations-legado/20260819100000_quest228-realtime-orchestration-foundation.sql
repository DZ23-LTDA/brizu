-- ============================================================
-- DZ23 REALTIME ORCHESTRATION — FOUNDATION
-- Quest 228: domain_events, outbox_events, dead_letter_events,
-- idempotency_records, sync columns, RLS, indexes
-- ============================================================

-- ============================================================
-- 1. ENUMS
-- ============================================================

DO $$ BEGIN
  CREATE TYPE domain_event_type AS ENUM (
    'APPOINTMENT_CREATED',
    'APPOINTMENT_UPDATED',
    'APPOINTMENT_CANCELLED',
    'APPOINTMENT_RESCHEDULED',
    'APPOINTMENT_STATUS_CHANGED',
    'PROFESSIONAL_BLOCK_CREATED',
    'PROFESSIONAL_BLOCK_REMOVED',
    'GOOGLE_BUSY_IMPORTED',
    'GOOGLE_SYNC_REQUESTED',
    'GOOGLE_SYNC_COMPLETED',
    'WHATSAPP_BOOKING_REQUESTED',
    'WHATSAPP_BOOKING_CREATED',
    'PAYMENT_CONFIRMED',
    'PAYMENT_FAILED'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE outbox_status AS ENUM (
    'PENDING',
    'PROCESSING',
    'DELIVERED',
    'FAILED',
    'DEAD_LETTER'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE sync_status_type AS ENUM (
    'idle',
    'syncing',
    'synced',
    'error'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ============================================================
-- 2. domain_events TABLE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.domain_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  aggregate_type  text NOT NULL,
  aggregate_id    uuid NOT NULL,
  event_type      domain_event_type NOT NULL,
  version         integer NOT NULL DEFAULT 1,
  source          text NOT NULL DEFAULT 'web',
  correlation_id  uuid,
  request_id      uuid,
  idempotency_key text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz,
  attempt_count   integer NOT NULL DEFAULT 0,
  last_error      text
);

CREATE INDEX IF NOT EXISTS idx_domain_events_tenant
  ON public.domain_events (tenant_id);
CREATE INDEX IF NOT EXISTS idx_domain_events_aggregate
  ON public.domain_events (aggregate_type, aggregate_id);
CREATE INDEX IF NOT EXISTS idx_domain_events_type
  ON public.domain_events (event_type);
CREATE INDEX IF NOT EXISTS idx_domain_events_correlation
  ON public.domain_events (correlation_id);
CREATE INDEX IF NOT EXISTS idx_domain_events_created
  ON public.domain_events (created_at DESC);

-- ============================================================
-- 3. outbox_events TABLE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.outbox_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  event_id        uuid NOT NULL REFERENCES public.domain_events(id) ON DELETE CASCADE,
  event_type      domain_event_type NOT NULL,
  aggregate_id    uuid NOT NULL,
  channel         text NOT NULL DEFAULT 'realtime',
  status          outbox_status NOT NULL DEFAULT 'PENDING',
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  attempt_count   integer NOT NULL DEFAULT 0,
  max_attempts    integer NOT NULL DEFAULT 5,
  next_attempt_at timestamptz,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  processed_at    timestamptz
);

CREATE INDEX IF NOT EXISTS idx_outbox_status
  ON public.outbox_events (status, next_attempt_at)
  WHERE status IN ('PENDING', 'PROCESSING');
CREATE INDEX IF NOT EXISTS idx_outbox_tenant
  ON public.outbox_events (tenant_id);
CREATE INDEX IF NOT EXISTS idx_outbox_event
  ON public.outbox_events (event_id);

-- ============================================================
-- 4. dead_letter_events TABLE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.dead_letter_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  outbox_event_id uuid NOT NULL REFERENCES public.outbox_events(id) ON DELETE CASCADE,
  event_type      domain_event_type NOT NULL,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  error           text,
  attempt_count   integer NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dead_letter_tenant
  ON public.dead_letter_events (tenant_id);
CREATE INDEX IF NOT EXISTS idx_dead_letter_created
  ON public.dead_letter_events (created_at DESC);

-- ============================================================
-- 5. idempotency_records TABLE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.idempotency_records (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  key           text NOT NULL,
  operation      text NOT NULL,
  request_hash   text,
  response       jsonb,
  status_code    integer,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  UNIQUE (tenant_id, key, operation)
);

CREATE INDEX IF NOT EXISTS idx_idem_tenant_key
  ON public.idempotency_records (tenant_id, key, operation);
CREATE INDEX IF NOT EXISTS idx_idem_expires
  ON public.idempotency_records (expires_at);

-- ============================================================
-- 6. SYNC COLUMNS ON appointments
-- ============================================================

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS sync_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS source text DEFAULT 'web',
  ADD COLUMN IF NOT EXISTS sync_status sync_status_type DEFAULT 'idle',
  ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

-- ============================================================
-- 7. SYNC COLUMNS ON professional_calendar_tokens
-- ============================================================

ALTER TABLE public.professional_calendar_tokens
  ADD COLUMN IF NOT EXISTS sync_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS sync_status sync_status_type DEFAULT 'idle';

-- ============================================================
-- 8. RLS — ENABLE ON ALL NEW TABLES
-- ============================================================

ALTER TABLE public.domain_events        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.outbox_events         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dead_letter_events    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.idempotency_records   ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- 9. RLS POLICIES (tenant isolation via is_shop_member)
-- ============================================================

-- domain_events: tenant = shop_id
DROP POLICY IF EXISTS domain_events_select_tenant ON public.domain_events;
CREATE POLICY domain_events_select_tenant
  ON public.domain_events FOR SELECT
  TO authenticated
  USING (tenant_id IN (
    SELECT id FROM public.shops s
    WHERE EXISTS (
      SELECT 1 FROM public.shop_members sm
      WHERE sm.shop_id = s.id AND sm.user_id = auth.uid()
    )
  ));

DROP POLICY IF EXISTS domain_events_insert_tenant ON public.domain_events;
CREATE POLICY domain_events_insert_tenant
  ON public.domain_events FOR INSERT
  TO authenticated
  WITH CHECK (tenant_id IN (
    SELECT id FROM public.shops s
    WHERE EXISTS (
      SELECT 1 FROM public.shop_members sm
      WHERE sm.shop_id = s.id AND sm.user_id = auth.uid()
    )
  ));

-- outbox_events: same pattern
DROP POLICY IF EXISTS outbox_select_tenant ON public.outbox_events;
CREATE POLICY outbox_select_tenant
  ON public.outbox_events FOR SELECT
  TO authenticated
  USING (tenant_id IN (
    SELECT id FROM public.shops s
    WHERE EXISTS (
      SELECT 1 FROM public.shop_members sm
      WHERE sm.shop_id = s.id AND sm.user_id = auth.uid()
    )
  ));

-- outbox_events: INSERT policy (defense in depth — primarily written by SECURITY DEFINER + service role)
DROP POLICY IF EXISTS outbox_insert_tenant ON public.outbox_events;
CREATE POLICY outbox_insert_tenant
  ON public.outbox_events FOR INSERT
  TO authenticated
  WITH CHECK (tenant_id IN (
    SELECT id FROM public.shops s
    WHERE EXISTS (
      SELECT 1 FROM public.shop_members sm
      WHERE sm.shop_id = s.id AND sm.user_id = auth.uid()
    )
  ));

-- outbox_events: UPDATE policy (allows status transitions by tenant members)
DROP POLICY IF EXISTS outbox_update_tenant ON public.outbox_events;
CREATE POLICY outbox_update_tenant
  ON public.outbox_events FOR UPDATE
  TO authenticated
  USING (tenant_id IN (
    SELECT id FROM public.shops s
    WHERE EXISTS (
      SELECT 1 FROM public.shop_members sm
      WHERE sm.shop_id = s.id AND sm.user_id = auth.uid()
    )
  ))
  WITH CHECK (tenant_id IN (
    SELECT id FROM public.shops s
    WHERE EXISTS (
      SELECT 1 FROM public.shop_members sm
      WHERE sm.shop_id = s.id AND sm.user_id = auth.uid()
    )
  ));

-- dead_letter_events: same pattern
DROP POLICY IF EXISTS dead_letter_select_tenant ON public.dead_letter_events;
CREATE POLICY dead_letter_select_tenant
  ON public.dead_letter_events FOR SELECT
  TO authenticated
  USING (tenant_id IN (
    SELECT id FROM public.shops s
    WHERE EXISTS (
      SELECT 1 FROM public.shop_members sm
      WHERE sm.shop_id = s.id AND sm.user_id = auth.uid()
    )
  ));

-- dead_letter_events: INSERT policy (defense in depth — primarily written by outbox worker)
DROP POLICY IF EXISTS dead_letter_insert_tenant ON public.dead_letter_events;
CREATE POLICY dead_letter_insert_tenant
  ON public.dead_letter_events FOR INSERT
  TO authenticated
  WITH CHECK (tenant_id IN (
    SELECT id FROM public.shops s
    WHERE EXISTS (
      SELECT 1 FROM public.shop_members sm
      WHERE sm.shop_id = s.id AND sm.user_id = auth.uid()
    )
  ));

-- idempotency_records: same pattern
DROP POLICY IF EXISTS idem_select_tenant ON public.idempotency_records;
CREATE POLICY idem_select_tenant
  ON public.idempotency_records FOR SELECT
  TO authenticated
  USING (tenant_id IN (
    SELECT id FROM public.shops s
    WHERE EXISTS (
      SELECT 1 FROM public.shop_members sm
      WHERE sm.shop_id = s.id AND sm.user_id = auth.uid()
    )
  ));

DROP POLICY IF EXISTS idem_insert_tenant ON public.idempotency_records;
CREATE POLICY idem_insert_tenant
  ON public.idempotency_records FOR INSERT
  TO authenticated
  WITH CHECK (tenant_id IN (
    SELECT id FROM public.shops s
    WHERE EXISTS (
      SELECT 1 FROM public.shop_members sm
      WHERE sm.shop_id = s.id AND sm.user_id = auth.uid()
    )
  ));

-- ============================================================
-- 10. TRIGGER: auto-emit APPOINTMENT_CREATED/UPDATED on insert
-- ============================================================

CREATE OR REPLACE FUNCTION public.emit_appointment_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  ev_type domain_event_type;
  src text;
  correlation uuid;
  ev_id uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    ev_type := 'APPOINTMENT_CREATED';
    src := COALESCE(NEW.source, 'web');
  ELSIF TG_OP = 'UPDATE' AND OLD.status <> NEW.status THEN
    ev_type := 'APPOINTMENT_STATUS_CHANGED';
    src := COALESCE(NEW.source, 'web');
  ELSIF TG_OP = 'UPDATE' THEN
    ev_type := 'APPOINTMENT_UPDATED';
    src := COALESCE(NEW.source, 'web');
  ELSE
    RETURN NEW;
  END IF;

  correlation := gen_random_uuid();

  INSERT INTO public.domain_events (
    tenant_id, aggregate_type, aggregate_id, event_type, version, source, correlation_id, payload
  ) VALUES (
    NEW.shop_id,
    'appointment',
    NEW.id,
    ev_type,
    NEW.version,
    src,
    correlation,
    jsonb_build_object(
      'appointment_id', NEW.id,
      'shop_id', NEW.shop_id,
      'professional_id', NEW.professional_id,
      'service_id', NEW.service_id,
      'starts_at', NEW.starts_at,
      'ends_at', NEW.ends_at,
      'status', NEW.status,
      'client_id', NEW.client_id,
      'google_event_id', NEW.google_event_id,
      'version', NEW.version
    )
  ) RETURNING id INTO ev_id;

  INSERT INTO public.outbox_events (
    tenant_id, event_id, event_type, aggregate_id, channel, status, payload
  ) VALUES (
    NEW.shop_id,
    ev_id,
    ev_type,
    NEW.id,
    'realtime',
    'PENDING',
    jsonb_build_object(
      'appointment_id', NEW.id,
      'shop_id', NEW.shop_id,
      'event_type', ev_type::text
    )
  );

  -- Also create outbox entries for Google and push channels
  INSERT INTO public.outbox_events (
    tenant_id, event_id, event_type, aggregate_id, channel, status, payload
  ) VALUES (
    NEW.shop_id,
    ev_id,
    ev_type,
    NEW.id,
    'google_sync',
    'PENDING',
    jsonb_build_object('appointment_id', NEW.id, 'event_type', ev_type::text)
  );

  INSERT INTO public.outbox_events (
    tenant_id, event_id, event_type, aggregate_id, channel, status, payload
  ) VALUES (
    NEW.shop_id,
    ev_id,
    ev_type,
    NEW.id,
    'push',
    'PENDING',
    jsonb_build_object('appointment_id', NEW.id, 'event_type', ev_type::text)
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_appointment_event ON public.appointments;
CREATE TRIGGER trg_appointment_event
  AFTER INSERT OR UPDATE ON public.appointments
  FOR EACH ROW
  EXECUTE FUNCTION public.emit_appointment_event();

-- ============================================================
-- 11. BUMP version ON UPDATE
-- ============================================================

CREATE OR REPLACE FUNCTION public.bump_appointment_version()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.version := OLD.version + 1;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bump_version ON public.appointments;
CREATE TRIGGER trg_bump_version
  BEFORE UPDATE ON public.appointments
  FOR EACH ROW
  WHEN (OLD.version = NEW.version)
  EXECUTE FUNCTION public.bump_appointment_version();

-- ============================================================
-- 12. HELPER: emit_event (callable from RPCs)
-- ============================================================

CREATE OR REPLACE FUNCTION public.emit_domain_event(
  p_tenant_id uuid,
  p_aggregate_type text,
  p_aggregate_id uuid,
  p_event_type domain_event_type,
  p_source text DEFAULT 'web',
  p_correlation_id uuid DEFAULT NULL,
  p_request_id uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_payload jsonb DEFAULT '{}'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  ev_id uuid;
BEGIN
  INSERT INTO public.domain_events (
    tenant_id, aggregate_type, aggregate_id, event_type, source,
    correlation_id, request_id, idempotency_key, payload
  ) VALUES (
    p_tenant_id, p_aggregate_type, p_aggregate_id, p_event_type, p_source,
    COALESCE(p_correlation_id, gen_random_uuid()),
    p_request_id,
    p_idempotency_key,
    p_payload
  )
  RETURNING id INTO ev_id;

  -- Create outbox entries for all channels (matching trigger behavior)
  INSERT INTO public.outbox_events (
    tenant_id, event_id, event_type, aggregate_id, channel, status, payload
  ) VALUES
    (p_tenant_id, ev_id, p_event_type, p_aggregate_id, 'realtime', 'PENDING', p_payload),
    (p_tenant_id, ev_id, p_event_type, p_aggregate_id, 'google_sync', 'PENDING', p_payload),
    (p_tenant_id, ev_id, p_event_type, p_aggregate_id, 'push', 'PENDING', p_payload);

  RETURN ev_id;
END;
$$;

-- ============================================================
-- 13. HELPER: check_idempotency (for replay protection)
-- ============================================================

CREATE OR REPLACE FUNCTION public.check_idempotency(
  p_tenant_id uuid,
  p_key text,
  p_operation text,
  p_request_hash text DEFAULT NULL
)
RETURNS TABLE(id uuid, response jsonb, status_code integer, is_replay boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  rec RECORD;
BEGIN
  SELECT id, response, status_code INTO rec
  FROM public.idempotency_records
  WHERE tenant_id = p_tenant_id AND key = p_key AND operation = p_operation
    AND expires_at > now()
  LIMIT 1;

  IF FOUND THEN
    RETURN QUERY SELECT rec.id, rec.response, rec.status_code, TRUE;
  ELSE
    RETURN QUERY SELECT NULL::uuid, NULL::jsonb, NULL::integer, FALSE;
  END IF;
END;
$$;

-- ============================================================
-- 14. HELPER: save_idempotency
-- ============================================================

CREATE OR REPLACE FUNCTION public.save_idempotency(
  p_tenant_id uuid,
  p_key text,
  p_operation text,
  p_request_hash text,
  p_response jsonb,
  p_status_code integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.idempotency_records (tenant_id, key, operation, request_hash, response, status_code)
  VALUES (p_tenant_id, p_key, p_operation, p_request_hash, p_response, p_status_code)
  ON CONFLICT (tenant_id, key, operation) DO NOTHING;
END;
$$;

-- ============================================================
-- 15. CLEANUP: old idempotency records (cron-safe)
-- ============================================================

CREATE OR REPLACE FUNCTION public.cleanup_idempotency_records()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted_count integer;
BEGIN
  DELETE FROM public.idempotency_records WHERE expires_at < now();
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;
