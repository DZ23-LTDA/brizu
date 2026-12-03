
-- Enterprise agenda: single source of truth with hard locks and realtime

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 1) Hard DB constraint: zero overlap per professional for non-canceled appointments
ALTER TABLE public.appointments DROP CONSTRAINT IF EXISTS appointments_no_overlap;
ALTER TABLE public.appointments
  ADD CONSTRAINT appointments_no_overlap
  EXCLUDE USING gist (
    professional_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (status NOT IN ('canceled','no_show'));

-- 2) Client preference
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS preferred_professional_id uuid REFERENCES public.professionals(id) ON DELETE SET NULL;

-- 3) Atomic booking RPC with row lock + conflict check + insert in one transaction
CREATE OR REPLACE FUNCTION public.book_appointment_safe(
  _shop_id uuid,
  _professional_id uuid,
  _service_id uuid,
  _client_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _price numeric,
  _notes text DEFAULT NULL
) RETURNS TABLE(ok boolean, appointment_id uuid, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE _id uuid;
BEGIN
  -- Serialize bookings for this professional during this transaction
  PERFORM pg_advisory_xact_lock(hashtextextended(_professional_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id
      AND (professional_id IS NULL OR professional_id = _professional_id)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'blocked'::text;
    RETURN;
  END IF;

  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, notes)
  VALUES (_shop_id, _professional_id, _service_id, _client_id, _starts_at, _ends_at, 'confirmed', _price, _notes)
  RETURNING id INTO _id;

  RETURN QUERY SELECT true, _id, NULL::text;
EXCEPTION WHEN unique_violation OR exclusion_violation THEN
  RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
END;
$$;

GRANT EXECUTE ON FUNCTION public.book_appointment_safe(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text) TO authenticated, service_role;

-- 4) Suggest alternative professionals at the same starting time (same shop, active pros)
CREATE OR REPLACE FUNCTION public.suggest_alternative_professionals(
  _shop_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _exclude_professional uuid DEFAULT NULL
) RETURNS TABLE(professional_id uuid, professional_name text)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.id, p.name
  FROM public.professionals p
  WHERE p.shop_id = _shop_id
    AND p.active = true
    AND (_exclude_professional IS NULL OR p.id <> _exclude_professional)
    AND NOT EXISTS (
      SELECT 1 FROM public.appointments a
      WHERE a.professional_id = p.id
        AND a.status NOT IN ('canceled','no_show')
        AND tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.barber_schedule_blocks b
      WHERE b.shop_id = _shop_id
        AND (b.professional_id IS NULL OR b.professional_id = p.id)
        AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
    )
  ORDER BY p.name;
$$;

GRANT EXECUTE ON FUNCTION public.suggest_alternative_professionals(uuid,timestamptz,timestamptz,uuid) TO authenticated, anon, service_role;

-- 5) Realtime so all channels reflect changes instantly
ALTER TABLE public.appointments REPLICA IDENTITY FULL;
ALTER TABLE public.barber_schedule_blocks REPLICA IDENTITY FULL;
DO $$ BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.appointments; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.barber_schedule_blocks; EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;
