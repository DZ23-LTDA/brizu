ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS confirmation_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS reminder_24h_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS reminder_2h_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS survey_sent_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_appointments_reminders_scan
  ON public.appointments (starts_at)
  WHERE status IN ('pending','confirmed');