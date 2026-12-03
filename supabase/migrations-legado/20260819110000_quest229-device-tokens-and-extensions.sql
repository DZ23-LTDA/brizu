-- ============================================================
-- DZ23 REALTIME ORCHESTRATION — DEVICE TOKENS + EXTENSIONS
-- Quest 229: device_tokens table, push notification support,
-- outbox_indexes, appointment version bump improvements
-- ============================================================

-- ============================================================
-- 1. device_tokens TABLE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.device_tokens (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  user_id         uuid NOT NULL,
  token           text NOT NULL,
  platform        text NOT NULL CHECK (platform IN ('web', 'android', 'ios')),
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id, token)
);

CREATE INDEX IF NOT EXISTS idx_device_tokens_user
  ON public.device_tokens (user_id)
  WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_device_tokens_tenant
  ON public.device_tokens (tenant_id);

-- RLS
ALTER TABLE public.device_tokens ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS device_tokens_select_own ON public.device_tokens;
CREATE POLICY device_tokens_select_own
  ON public.device_tokens FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS device_tokens_insert_own ON public.device_tokens;
CREATE POLICY device_tokens_insert_own
  ON public.device_tokens FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS device_tokens_update_own ON public.device_tokens;
CREATE POLICY device_tokens_update_own
  ON public.device_tokens FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS device_tokens_delete_own ON public.device_tokens;
CREATE POLICY device_tokens_delete_own
  ON public.device_tokens FOR DELETE
  TO authenticated
  USING (user_id = auth.uid());

-- ============================================================
-- 2. ADD cancelled_at/cancelled_by/cancellation_reason to appointments
--    IF they don't exist yet
-- ============================================================

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by uuid,
  ADD COLUMN IF NOT EXISTS cancellation_reason text,
  ADD COLUMN IF NOT EXISTS rescheduled_at timestamptz,
  ADD COLUMN IF NOT EXISTS rescheduled_by uuid,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

-- ============================================================
-- 3. ADD label column to calendar_busy_blocks (privacy)
--    For storing privacy-safe labels instead of event summaries
-- ============================================================

ALTER TABLE public.calendar_busy_blocks
  ADD COLUMN IF NOT EXISTS label text DEFAULT 'Indisponível',
  ADD COLUMN IF NOT EXISTS sync_version integer DEFAULT 0;

-- ============================================================
-- 4. ADD outbox indexes for performance
-- ============================================================

CREATE INDEX IF NOT EXISTS idx_outbox_channel_status
  ON public.outbox_events (channel, status, next_attempt_at)
  WHERE status IN ('PENDING', 'PROCESSING');

-- ============================================================
-- 5. HELPER: increment_sync_version (for atomic version increment)
-- ============================================================

CREATE OR REPLACE FUNCTION public.increment_sync_version(
  p_professional_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  new_version integer;
BEGIN
  UPDATE public.professional_calendar_tokens
  SET sync_version = sync_version + 1,
      last_synced_at = now(),
      sync_status = 'synced'
  WHERE professional_id = p_professional_id
  RETURNING sync_version INTO new_version;

  RETURN COALESCE(new_version, 0);
END;
$$;

-- ============================================================
-- 6. HELPER: get_outbox_stats (for health/observability)
-- ============================================================

CREATE OR REPLACE FUNCTION public.get_outbox_stats(
  p_tenant_id uuid DEFAULT NULL
)
RETURNS TABLE(pending bigint, processing bigint, failed bigint, dead_letter bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_tenant_id IS NOT NULL THEN
    SELECT count(*) INTO pending FROM public.outbox_events WHERE status = 'PENDING' AND tenant_id = p_tenant_id;
    SELECT count(*) INTO processing FROM public.outbox_events WHERE status = 'PROCESSING' AND tenant_id = p_tenant_id;
    SELECT count(*) INTO failed FROM public.outbox_events WHERE status = 'FAILED' AND tenant_id = p_tenant_id;
    SELECT count(*) INTO dead_letter FROM public.dead_letter_events WHERE tenant_id = p_tenant_id;
  ELSE
    SELECT count(*) INTO pending FROM public.outbox_events WHERE status = 'PENDING';
    SELECT count(*) INTO processing FROM public.outbox_events WHERE status = 'PROCESSING';
    SELECT count(*) INTO failed FROM public.outbox_events WHERE status = 'FAILED';
    SELECT count(*) INTO dead_letter FROM public.dead_letter_events;
  END IF;
END;
$$;
