-- Rollback script for quest228/quest229
-- Drops all objects created by the migrations
-- WARNING: This destroys data in the new tables only (does not affect appointments data)

-- Drop triggers
DROP TRIGGER IF EXISTS trg_appointment_event ON public.appointments;
DROP TRIGGER IF EXISTS trg_bump_version ON public.appointments;

-- Drop functions (SECURITY DEFINER)
DROP FUNCTION IF EXISTS public.emit_appointment_event() CASCADE;
DROP FUNCTION IF EXISTS public.emit_domain_event(uuid, text, uuid, domain_event_type, text, uuid, uuid, text, jsonb) CASCADE;
DROP FUNCTION IF EXISTS public.check_idempotency(uuid, text, text, text) CASCADE;
DROP FUNCTION IF EXISTS public.save_idempotency(uuid, text, text, text, jsonb, integer) CASCADE;
DROP FUNCTION IF EXISTS public.cleanup_idempotency_records() CASCADE;
DROP FUNCTION IF EXISTS public.bump_appointment_version() CASCADE;
DROP FUNCTION IF EXISTS public.increment_sync_version(uuid) CASCADE;
DROP FUNCTION IF EXISTS public.get_outbox_stats(uuid) CASCADE;

-- Drop tables (FK CASCADE handles dependencies)
DROP TABLE IF EXISTS public.dead_letter_events CASCADE;
DROP TABLE IF EXISTS public.outbox_events CASCADE;
DROP TABLE IF EXISTS public.domain_events CASCADE;
DROP TABLE IF EXISTS public.idempotency_records CASCADE;
DROP TABLE IF EXISTS public.device_tokens CASCADE;

-- Drop columns added by migrations
ALTER TABLE public.appointments
  DROP COLUMN IF EXISTS version,
  DROP COLUMN IF EXISTS sync_version,
  DROP COLUMN IF EXISTS last_synced_at,
  DROP COLUMN IF EXISTS source,
  DROP COLUMN IF EXISTS sync_status,
  DROP COLUMN IF EXISTS updated_at;

ALTER TABLE public.professional_calendar_tokens
  DROP COLUMN IF EXISTS sync_version,
  DROP COLUMN IF EXISTS last_synced_at,
  DROP COLUMN IF EXISTS sync_status;

ALTER TABLE public.calendar_busy_blocks
  DROP COLUMN IF EXISTS sync_version,
  DROP COLUMN IF EXISTS last_synced_at,
  DROP COLUMN IF EXISTS sync_status;

-- Drop enums
DROP TYPE IF EXISTS public.domain_event_type CASCADE;
DROP TYPE IF EXISTS public.outbox_status CASCADE;
DROP TYPE IF EXISTS public.sync_status_type CASCADE;
