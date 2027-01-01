-- Desfaz a 20261124003335. REABRE a falha: reativar, cadastrar em lote e save_professional_with_services voltam a passar do
-- limite do plano. Não mexe em nenhum profissional. O app desta versão lê Licenças e Planos por brizu_uso_das_licencas:
-- volte o app antes, ou essa tela dá erro.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

DROP TRIGGER teto_de_profissionais_ao_cadastrar ON public.professionals;
DROP TRIGGER teto_de_profissionais_ao_ativar ON public.professionals;
DROP FUNCTION private.brizu_conferir_teto_de_profissionais();
DROP FUNCTION public.brizu_uso_das_licencas(timestamptz);

CREATE FUNCTION public.dz23_entitlement_limit(_shop_id uuid, _feature text) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT e.limit_value
  FROM public.dz23_plan_state(_shop_id) st
  JOIN public.plan_entitlements e
    ON e.vertical = st.vertical
   AND e.feature  = _feature
   AND e.tier     = CASE WHEN st.access = 'TRIAL' THEN 'trial' ELSE st.tier END
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.dz23_entitlement_limit(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.dz23_entitlement_limit(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.dz23_within_professional_limit(_shop_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE
    WHEN coalesce(auth.role(), '') = 'service_role' THEN true
    WHEN session_user IN ('supabase_admin', 'postgres') THEN true
    WHEN auth.uid() IS NULL
      OR NOT public.is_shop_member(_shop_id, auth.uid()) THEN false
    ELSE (
      WITH lim AS (
        SELECT public.dz23_entitlement_limit(
          _shop_id,
          'profissionais_limite'
        ) AS v
      )
      SELECT (SELECT v FROM lim) IS NULL
          OR (
            SELECT count(*)
            FROM public.professionals p
            WHERE p.shop_id = _shop_id
              AND coalesce(p.active, true)
          ) < (SELECT v FROM lim)
    )
  END;
$$;

COMMENT ON FUNCTION public.dz23_within_professional_limit(_shop_id uuid) IS 'Enforces the active-professional entitlement for the caller own shop; backend roles retain internal access.';
DROP FUNCTION private.brizu_teto_de_profissionais(uuid);

CREATE POLICY dz23_professional_limit ON public.professionals AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.dz23_within_professional_limit(shop_id));

COMMIT;
