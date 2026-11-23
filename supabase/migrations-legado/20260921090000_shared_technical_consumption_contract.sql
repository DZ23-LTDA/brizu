-- Shared technical product consumption for DZ23 Beauty and Barber appointments.
-- Completion, inventory movements and the immutable snapshot are one transaction.

CREATE TABLE IF NOT EXISTS public.service_consumption_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  service_id uuid NOT NULL REFERENCES public.services(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  expected_quantity numeric(14,3) NOT NULL CHECK (expected_quantity > 0),
  unit text NOT NULL DEFAULT 'UN',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, service_id, product_id)
);

CREATE TABLE IF NOT EXISTS public.actual_consumptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  appointment_id uuid NOT NULL REFERENCES public.appointments(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  template_id uuid REFERENCES public.service_consumption_templates(id) ON DELETE SET NULL,
  expected_quantity numeric(14,3) NOT NULL CHECK (expected_quantity > 0),
  actual_quantity numeric(14,3) NOT NULL CHECK (actual_quantity > 0),
  unit text NOT NULL DEFAULT 'UN',
  recorded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (appointment_id, product_id)
);

CREATE TABLE IF NOT EXISTS public.appointment_consumption_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  appointment_id uuid NOT NULL REFERENCES public.appointments(id) ON DELETE RESTRICT UNIQUE,
  service_id uuid REFERENCES public.services(id) ON DELETE SET NULL,
  recorded_by uuid,
  template_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  consumptions_created integer NOT NULL DEFAULT 0 CHECK (consumptions_created >= 0),
  stock_movements_created integer NOT NULL DEFAULT 0 CHECK (stock_movements_created >= 0),
  completed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS service_consumption_templates_lookup_idx
  ON public.service_consumption_templates (shop_id, service_id)
  WHERE active = true;
CREATE INDEX IF NOT EXISTS actual_consumptions_shop_appointment_idx
  ON public.actual_consumptions (shop_id, appointment_id);
CREATE INDEX IF NOT EXISTS appointment_consumption_runs_shop_completed_idx
  ON public.appointment_consumption_runs (shop_id, completed_at DESC);

ALTER TABLE public.service_consumption_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.actual_consumptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointment_consumption_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_consumption_templates: members read" ON public.service_consumption_templates;
DROP POLICY IF EXISTS "service_consumption_templates: members write" ON public.service_consumption_templates;
DROP POLICY IF EXISTS "service consumption templates members read" ON public.service_consumption_templates;
CREATE POLICY "service consumption templates members read"
  ON public.service_consumption_templates FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));

DROP POLICY IF EXISTS "actual_consumptions: members read" ON public.actual_consumptions;
DROP POLICY IF EXISTS "actual_consumptions: members write" ON public.actual_consumptions;
DROP POLICY IF EXISTS "actual consumptions members read" ON public.actual_consumptions;
CREATE POLICY "actual consumptions members read"
  ON public.actual_consumptions FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));

DROP POLICY IF EXISTS "appointment consumption runs members read" ON public.appointment_consumption_runs;
CREATE POLICY "appointment consumption runs members read"
  ON public.appointment_consumption_runs FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));

REVOKE INSERT, UPDATE, DELETE ON public.service_consumption_templates
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE INSERT, UPDATE, DELETE ON public.actual_consumptions
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE INSERT, UPDATE, DELETE ON public.appointment_consumption_runs
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.service_consumption_templates, public.actual_consumptions,
  public.appointment_consumption_runs TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.replace_service_consumption_templates(
  _shop_id uuid,
  _service_id uuid,
  _items jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_count integer;
BEGIN
  IF _items IS NULL OR jsonb_typeof(_items) <> 'array' THEN
    RAISE EXCEPTION 'invalid_template_items';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.services s
    WHERE s.id = _service_id AND s.shop_id = _shop_id
  ) THEN
    RAISE EXCEPTION 'service_not_found';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('dz23-consumption:' || _shop_id::text || ':' || _service_id::text, 0)
  );

  CREATE TEMP TABLE IF NOT EXISTS pg_temp.validated_consumption_items (
    product_id uuid PRIMARY KEY,
    expected_quantity numeric(14,3) NOT NULL,
    unit text NOT NULL
  ) ON COMMIT DROP;
  TRUNCATE pg_temp.validated_consumption_items;

  INSERT INTO pg_temp.validated_consumption_items (product_id, expected_quantity, unit)
  SELECT
    (item.value ->> 'product_id')::uuid,
    (item.value ->> 'expected_quantity')::numeric(14,3),
    upper(p.unit)
  FROM jsonb_array_elements(_items) AS item(value)
  JOIN public.products p
    ON p.id = (item.value ->> 'product_id')::uuid
   AND p.shop_id = _shop_id
   AND p.active = true
  WHERE (item.value ->> 'expected_quantity')::numeric > 0;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> jsonb_array_length(_items) THEN
    RAISE EXCEPTION 'invalid_template_items';
  END IF;

  DELETE FROM public.service_consumption_templates t
  WHERE t.shop_id = _shop_id AND t.service_id = _service_id;

  INSERT INTO public.service_consumption_templates (
    shop_id, service_id, product_id, expected_quantity, unit, active
  )
  SELECT _shop_id, _service_id, i.product_id, i.expected_quantity, i.unit, true
  FROM pg_temp.validated_consumption_items i
  ORDER BY i.product_id;

  RETURN v_count;
EXCEPTION
  WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RAISE EXCEPTION 'invalid_template_items';
END;
$function$;

REVOKE ALL ON FUNCTION public.replace_service_consumption_templates(uuid,uuid,jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_service_consumption_templates(uuid,uuid,jsonb)
  TO service_role;

CREATE OR REPLACE FUNCTION public.upsert_service_consumption_template(
  _shop_id uuid,
  _service_id uuid,
  _product_id uuid,
  _expected_quantity numeric,
  _active boolean DEFAULT true
)
RETURNS TABLE (template_id uuid, expected_quantity numeric)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_unit text;
BEGIN
  IF _expected_quantity IS NULL OR _expected_quantity <= 0 OR _expected_quantity > 1000000 THEN
    RAISE EXCEPTION 'invalid_template_items';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.services s
    WHERE s.id = _service_id AND s.shop_id = _shop_id
  ) THEN
    RAISE EXCEPTION 'service_not_found';
  END IF;

  SELECT upper(p.unit) INTO v_unit
  FROM public.products p
  WHERE p.id = _product_id AND p.shop_id = _shop_id AND p.active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_template_items'; END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('dz23-consumption:' || _shop_id::text || ':' || _service_id::text, 0)
  );

  INSERT INTO public.service_consumption_templates (
    shop_id, service_id, product_id, expected_quantity, unit, active, updated_at
  ) VALUES (
    _shop_id, _service_id, _product_id, _expected_quantity, v_unit, _active, now()
  )
  ON CONFLICT (shop_id, service_id, product_id) DO UPDATE
    SET expected_quantity = excluded.expected_quantity,
        unit = excluded.unit,
        active = excluded.active,
        updated_at = now()
  RETURNING id, service_consumption_templates.expected_quantity
    INTO template_id, expected_quantity;
  RETURN NEXT;
END;
$function$;

REVOKE ALL ON FUNCTION public.upsert_service_consumption_template(uuid,uuid,uuid,numeric,boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_service_consumption_template(uuid,uuid,uuid,numeric,boolean)
  TO service_role;

CREATE OR REPLACE FUNCTION public.complete_appointment_with_consumption(
  _appointment_id uuid,
  _recorded_by uuid
)
RETURNS TABLE (
  appointment_id uuid,
  consumptions_created integer,
  stock_movements_created integer,
  idempotent_hit boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_appointment record;
  v_existing public.appointment_consumption_runs%ROWTYPE;
  v_template record;
  v_snapshot jsonb;
  v_consumptions integer := 0;
  v_movements integer := 0;
BEGIN
  SELECT a.id, a.shop_id, a.service_id, a.status::text AS status
    INTO v_appointment
  FROM public.appointments a
  WHERE a.id = _appointment_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'appointment_not_found'; END IF;

  SELECT r.* INTO v_existing
  FROM public.appointment_consumption_runs r
  WHERE r.appointment_id = _appointment_id;

  IF FOUND THEN
    appointment_id := _appointment_id;
    consumptions_created := v_existing.consumptions_created;
    stock_movements_created := v_existing.stock_movements_created;
    idempotent_hit := true;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_appointment.status = 'completed' THEN
    RAISE EXCEPTION 'legacy_completed_without_consumption';
  END IF;
  IF v_appointment.status IN ('canceled', 'no_show') THEN
    RAISE EXCEPTION 'invalid_appointment_state';
  END IF;

  IF v_appointment.service_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended(
        'dz23-consumption:' || v_appointment.shop_id::text || ':' || v_appointment.service_id::text,
        0
      )
    );
  END IF;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'template_id', t.id,
        'product_id', t.product_id,
        'expected_quantity', t.expected_quantity,
        'unit', t.unit
      ) ORDER BY t.product_id
    ),
    '[]'::jsonb
  )
  INTO v_snapshot
  FROM public.service_consumption_templates t
  WHERE t.shop_id = v_appointment.shop_id
    AND t.service_id = v_appointment.service_id
    AND t.active = true;

  FOR v_template IN
    SELECT t.id, t.product_id, t.expected_quantity, t.unit
    FROM public.service_consumption_templates t
    WHERE t.shop_id = v_appointment.shop_id
      AND t.service_id = v_appointment.service_id
      AND t.active = true
    ORDER BY t.product_id
  LOOP
    INSERT INTO public.actual_consumptions (
      shop_id, appointment_id, product_id, template_id,
      expected_quantity, actual_quantity, unit, recorded_by
    ) VALUES (
      v_appointment.shop_id, _appointment_id, v_template.product_id, v_template.id,
      v_template.expected_quantity, v_template.expected_quantity, v_template.unit, _recorded_by
    );
    v_consumptions := v_consumptions + 1;

    PERFORM m.movement_id
    FROM public.record_stock_movement(
      v_appointment.shop_id,
      v_template.product_id,
      'out',
      v_template.expected_quantity,
      'appt_' || replace(_appointment_id::text, '-', '') || '_' || replace(v_template.product_id::text, '-', ''),
      'consumo técnico do atendimento',
      _recorded_by
    ) m;
    v_movements := v_movements + 1;
  END LOOP;

  INSERT INTO public.appointment_consumption_runs (
    shop_id, appointment_id, service_id, recorded_by, template_snapshot,
    consumptions_created, stock_movements_created
  ) VALUES (
    v_appointment.shop_id, _appointment_id, v_appointment.service_id, _recorded_by,
    v_snapshot, v_consumptions, v_movements
  );

  UPDATE public.appointments
     SET status = 'completed'
   WHERE id = _appointment_id;

  appointment_id := _appointment_id;
  consumptions_created := v_consumptions;
  stock_movements_created := v_movements;
  idempotent_hit := false;
  RETURN NEXT;
END;
$function$;

REVOKE ALL ON FUNCTION public.complete_appointment_with_consumption(uuid,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_appointment_with_consumption(uuid,uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION public.prevent_direct_appointment_completion()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF new.status::text = 'completed'
     AND old.status::text IS DISTINCT FROM 'completed'
     AND coalesce(current_setting('request.jwt.claim.role', true), '') = 'authenticated' THEN
    RAISE EXCEPTION 'complete_via_server_operation';
  END IF;
  RETURN new;
END;
$function$;

DROP TRIGGER IF EXISTS appointments_require_atomic_completion ON public.appointments;
CREATE TRIGGER appointments_require_atomic_completion
  BEFORE UPDATE OF status ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.prevent_direct_appointment_completion();

REVOKE ALL ON FUNCTION public.prevent_direct_appointment_completion()
  FROM PUBLIC, anon, authenticated;

DO $verify$
BEGIN
  IF to_regprocedure('public.record_stock_movement(uuid,uuid,text,numeric,text,text,uuid)') IS NULL
     OR to_regprocedure('public.complete_appointment_with_consumption(uuid,uuid)') IS NULL
     OR to_regprocedure('public.replace_service_consumption_templates(uuid,uuid,jsonb)') IS NULL
     OR to_regprocedure('public.upsert_service_consumption_template(uuid,uuid,uuid,numeric,boolean)') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM pg_trigger
       WHERE tgrelid = 'public.appointments'::regclass
         AND tgname = 'appointments_require_atomic_completion'
         AND NOT tgisinternal
     ) THEN
    RAISE EXCEPTION 'shared_technical_consumption_verification_failed';
  END IF;
END;
$verify$;
