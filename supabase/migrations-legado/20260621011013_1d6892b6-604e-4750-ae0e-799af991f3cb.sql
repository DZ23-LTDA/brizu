-- Recurrence + Check-in fields
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS recurrence_rule TEXT,
  ADD COLUMN IF NOT EXISTS recurrence_parent_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS check_in_token TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS checked_in_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_appt_recur_parent ON public.appointments(recurrence_parent_id);
CREATE INDEX IF NOT EXISTS idx_appt_checkin_token ON public.appointments(check_in_token);

-- Unified conflict checker (appointments + blocks)
CREATE OR REPLACE FUNCTION public.check_slot_conflict(
  _shop_id UUID,
  _professional_id UUID,
  _starts_at TIMESTAMPTZ,
  _ends_at TIMESTAMPTZ,
  _exclude_appt UUID DEFAULT NULL
) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND (_exclude_appt IS NULL OR id <> _exclude_appt)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id
      AND (professional_id IS NULL OR professional_id = _professional_id)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  )
$$;

-- Backfill check_in_tokens for future appointments
UPDATE public.appointments
SET check_in_token = encode(gen_random_bytes(12), 'hex')
WHERE check_in_token IS NULL AND starts_at > now();

-- Trigger to auto-generate token on insert
CREATE OR REPLACE FUNCTION public.set_checkin_token()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.check_in_token IS NULL THEN
    NEW.check_in_token := encode(gen_random_bytes(12), 'hex');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_appt_checkin_token ON public.appointments;
CREATE TRIGGER trg_appt_checkin_token
  BEFORE INSERT ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.set_checkin_token();