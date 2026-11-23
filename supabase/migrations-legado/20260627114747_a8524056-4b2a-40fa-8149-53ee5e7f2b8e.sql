
CREATE OR REPLACE FUNCTION public.sofia_log_action(
  _shop_id uuid,
  _kind text,
  _payload jsonb DEFAULT '{}'::jsonb
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  new_id uuid;
BEGIN
  INSERT INTO public.sofia_actions (shop_id, kind, title, payload, status)
  VALUES (_shop_id, _kind, _kind, COALESCE(_payload, '{}'::jsonb), 'logged')
  RETURNING id INTO new_id;
  RETURN new_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.sofia_log_action(uuid, text, jsonb) TO service_role;
