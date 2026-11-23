
CREATE TABLE IF NOT EXISTS public.appointment_holds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  professional_id UUID NOT NULL REFERENCES public.professionals(id) ON DELETE CASCADE,
  service_id UUID REFERENCES public.services(id) ON DELETE SET NULL,
  client_id UUID REFERENCES public.clients(id) ON DELETE CASCADE,
  held_by UUID NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_appointment_holds_prof_time
  ON public.appointment_holds (professional_id, expires_at, starts_at, ends_at);

CREATE INDEX IF NOT EXISTS idx_appointment_holds_expires
  ON public.appointment_holds (expires_at);

CREATE INDEX IF NOT EXISTS idx_appointment_holds_held_by
  ON public.appointment_holds (held_by);

GRANT SELECT, INSERT, DELETE ON public.appointment_holds TO authenticated;
GRANT ALL ON public.appointment_holds TO service_role;

ALTER TABLE public.appointment_holds ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "users see own holds" ON public.appointment_holds;
CREATE POLICY "users see own holds"
  ON public.appointment_holds FOR SELECT
  TO authenticated
  USING (held_by = auth.uid());

DROP POLICY IF EXISTS "users delete own holds" ON public.appointment_holds;
CREATE POLICY "users delete own holds"
  ON public.appointment_holds FOR DELETE
  TO authenticated
  USING (held_by = auth.uid());

CREATE OR REPLACE FUNCTION public.hold_slot(
  _shop_id UUID,
  _professional_id UUID,
  _service_id UUID,
  _client_id UUID,
  _starts_at TIMESTAMPTZ,
  _ends_at TIMESTAMPTZ,
  _ttl_seconds INTEGER DEFAULT 90
) RETURNS TABLE(ok BOOLEAN, hold_id UUID, expires_at TIMESTAMPTZ, error TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _uid UUID := auth.uid();
  _hold_id UUID;
  _exp TIMESTAMPTZ;
  _ttl INTEGER := GREATEST(15, LEAST(600, COALESCE(_ttl_seconds, 90)));
BEGIN
  IF _uid IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'not_authenticated'; RETURN;
  END IF;
  IF _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'invalid_time'; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_professional_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'slot_taken'; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointment_holds h
    WHERE h.professional_id = _professional_id
      AND h.expires_at > now()
      AND h.held_by <> _uid
      AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'slot_held'; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id
      AND (professional_id IS NULL OR professional_id = _professional_id)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'blocked'; RETURN;
  END IF;

  _exp := now() + make_interval(secs => _ttl);

  DELETE FROM public.appointment_holds h
   WHERE h.professional_id = _professional_id
     AND h.held_by = _uid
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)');

  INSERT INTO public.appointment_holds
    (shop_id, professional_id, service_id, client_id, held_by, starts_at, ends_at, expires_at)
  VALUES
    (_shop_id, _professional_id, _service_id, _client_id, _uid, _starts_at, _ends_at, _exp)
  RETURNING id INTO _hold_id;

  RETURN QUERY SELECT true, _hold_id, _exp, NULL::text;
END; $$;

CREATE OR REPLACE FUNCTION public.release_hold(_hold_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _uid UUID := auth.uid();
BEGIN
  IF _uid IS NULL THEN RETURN false; END IF;
  DELETE FROM public.appointment_holds
   WHERE id = _hold_id AND held_by = _uid;
  RETURN FOUND;
END; $$;

CREATE OR REPLACE FUNCTION public.cleanup_expired_appointment_holds()
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _n INTEGER;
BEGIN
  DELETE FROM public.appointment_holds WHERE expires_at < now();
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN _n;
END; $$;

CREATE OR REPLACE FUNCTION public.book_appointment_safe(
  _shop_id UUID,
  _professional_id UUID,
  _service_id UUID,
  _client_id UUID,
  _starts_at TIMESTAMPTZ,
  _ends_at TIMESTAMPTZ,
  _price NUMERIC,
  _notes TEXT DEFAULT NULL
) RETURNS TABLE(ok BOOLEAN, appointment_id UUID, error TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _id UUID;
  _auth_user_id UUID;
BEGIN
  _auth_user_id := auth.uid();
  IF _auth_user_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'not_authenticated'::text; RETURN;
  END IF;

  IF _shop_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.shops
    WHERE id = _shop_id AND marketplace_visible = true AND plan_status = 'active'
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'shop_not_found'::text; RETURN;
  END IF;

  IF _client_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.clients
    WHERE id = _client_id AND shop_id = _shop_id
      AND (auth_user_id = _auth_user_id OR user_id = _auth_user_id)
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'client_not_allowed'::text; RETURN;
  END IF;

  IF _professional_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.professionals
    WHERE id = _professional_id AND shop_id = _shop_id AND active = true
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'professional_required'::text; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_professional_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointment_holds h
    WHERE h.professional_id = _professional_id
      AND h.expires_at > now()
      AND h.held_by <> _auth_user_id
      AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id
      AND (professional_id IS NULL OR professional_id = _professional_id)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'blocked'::text; RETURN;
  END IF;

  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, notes)
  VALUES (_shop_id, _professional_id, _service_id, _client_id, _starts_at, _ends_at, 'confirmed', COALESCE(_price, 0), _notes)
  RETURNING id INTO _id;

  DELETE FROM public.appointment_holds h
   WHERE h.professional_id = _professional_id
     AND h.held_by = _auth_user_id
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)');

  RETURN QUERY SELECT true, _id, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, NULL::uuid, 'internal_error'::text;
END; $$;

CREATE OR REPLACE FUNCTION public.cleanup_sofia_audit_log(retention_days INTEGER DEFAULT 90)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _days INTEGER := GREATEST(1, COALESCE(retention_days, 90));
  _n INTEGER := 0;
BEGIN
  DELETE FROM public.sofia_audit_log
   WHERE created_at < (now() - make_interval(days => _days));
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN _n;
END; $$;

CREATE OR REPLACE FUNCTION public.expire_shop_claim_invites()
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _n INTEGER := 0;
BEGIN
  UPDATE public.shop_claim_invites
     SET status = 'expired'
   WHERE status = 'active' AND expires_at < now();
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN _n;
END; $$;

CREATE EXTENSION IF NOT EXISTS pg_cron;

DO $$ BEGIN PERFORM cron.unschedule('cleanup-appointment-holds'); EXCEPTION WHEN OTHERS THEN NULL; END $$;
DO $$ BEGIN PERFORM cron.unschedule('cleanup-sofia-audit-log'); EXCEPTION WHEN OTHERS THEN NULL; END $$;
DO $$ BEGIN PERFORM cron.unschedule('expire-shop-claim-invites'); EXCEPTION WHEN OTHERS THEN NULL; END $$;

SELECT cron.schedule('cleanup-appointment-holds', '*/5 * * * *',
  $$ SELECT public.cleanup_expired_appointment_holds(); $$);

SELECT cron.schedule('cleanup-sofia-audit-log', '10 3 * * *',
  $$ SELECT public.cleanup_sofia_audit_log(90); $$);

SELECT cron.schedule('expire-shop-claim-invites', '0 * * * *',
  $$ SELECT public.expire_shop_claim_invites(); $$);
