
ALTER TABLE public.sofia_actions DROP CONSTRAINT IF EXISTS sofia_actions_kind_check;
ALTER TABLE public.sofia_actions ADD CONSTRAINT sofia_actions_kind_check
  CHECK (kind = ANY (ARRAY[
    'campaign_dormant','campaign_at_risk','campaign_birthday','campaign_low_occupancy','custom',
    'appointment_create','appointment_update','appointment_cancel','appointment_reschedule'
  ]));

ALTER TABLE public.sofia_actions ADD COLUMN IF NOT EXISTS appointment_id uuid REFERENCES public.appointments(id) ON DELETE SET NULL;
ALTER TABLE public.sofia_actions ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES public.clients(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS sofia_actions_appointment_idx ON public.sofia_actions(appointment_id);
CREATE INDEX IF NOT EXISTS sofia_actions_customer_idx ON public.sofia_actions(customer_id);
CREATE INDEX IF NOT EXISTS sofia_actions_shop_kind_idx ON public.sofia_actions(shop_id, kind, created_at DESC);

CREATE OR REPLACE FUNCTION public.sofia_log_appointment_action(
  _shop_id uuid,
  _kind text,
  _title text,
  _appointment_id uuid DEFAULT NULL,
  _customer_id uuid DEFAULT NULL,
  _input jsonb DEFAULT '{}'::jsonb,
  _output jsonb DEFAULT '{}'::jsonb,
  _status text DEFAULT 'succeeded'
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _id uuid;
BEGIN
  IF _kind NOT IN ('appointment_create','appointment_update','appointment_cancel','appointment_reschedule') THEN
    RAISE EXCEPTION 'invalid sofia appointment kind: %', _kind;
  END IF;
  INSERT INTO public.sofia_actions
    (shop_id, kind, title, payload, result, status, appointment_id, customer_id, executed_at)
  VALUES
    (_shop_id, _kind, _title, COALESCE(_input,'{}'::jsonb), COALESCE(_output,'{}'::jsonb), _status, _appointment_id, _customer_id, now())
  RETURNING id INTO _id;
  RETURN _id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.sofia_log_appointment_action(uuid,text,text,uuid,uuid,jsonb,jsonb,text) TO authenticated, service_role;
