-- Desfaz a 20261124003733: recria a função como estava no esquema inicial, só para o servidor.
BEGIN;

-- o corpo cita uma tabela que não existe: o esquema inicial também a criou sem conferir
SET LOCAL check_function_bodies = off;

CREATE FUNCTION public.has_active_plan_any(user_uuid uuid, check_env text DEFAULT 'sandbox'::text) RETURNS boolean
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT public.has_active_plan(user_uuid, check_env)
      OR EXISTS (
        SELECT 1 FROM public.asaas_subscriptions
        WHERE user_id = user_uuid
          AND environment = check_env
          AND status = 'active'
      );
$$;

REVOKE ALL ON FUNCTION public.has_active_plan_any(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.has_active_plan_any(uuid, text) TO service_role;

COMMIT;
