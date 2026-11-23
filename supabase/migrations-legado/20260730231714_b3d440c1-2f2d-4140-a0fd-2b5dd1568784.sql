ALTER VIEW public.marketplace_shop_stats SET (security_invoker = off);
ALTER VIEW public.marketplace_top_services SET (security_invoker = off);
ALTER VIEW public.marketplace_top_professionals SET (security_invoker = off);
ALTER VIEW public.shop_public_kpis SET (security_invoker = off);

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

CREATE TABLE IF NOT EXISTS public.shop_secrets (
  shop_id UUID PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  evolution_webhook_secret TEXT,
  ai_system_prompt TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT ALL ON public.shop_secrets TO service_role;
ALTER TABLE public.shop_secrets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Shop owners manage own secrets" ON public.shop_secrets;
CREATE POLICY "Shop owners manage own secrets"
  ON public.shop_secrets
  FOR ALL
  TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));

DROP TRIGGER IF EXISTS update_shop_secrets_updated_at ON public.shop_secrets;
CREATE TRIGGER update_shop_secrets_updated_at
  BEFORE UPDATE ON public.shop_secrets
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

INSERT INTO public.shop_secrets (shop_id, evolution_webhook_secret, ai_system_prompt)
SELECT id, evolution_webhook_secret, ai_system_prompt
FROM public.shops
WHERE evolution_webhook_secret IS NOT NULL OR ai_system_prompt IS NOT NULL
ON CONFLICT (shop_id) DO NOTHING;

ALTER TABLE public.shops DROP COLUMN IF EXISTS evolution_webhook_secret;
ALTER TABLE public.shops DROP COLUMN IF EXISTS ai_system_prompt;

DROP POLICY IF EXISTS psc_member_write ON public.public_services_cache;
DROP POLICY IF EXISTS psc_member_update ON public.public_services_cache;
DROP POLICY IF EXISTS psc_member_delete ON public.public_services_cache;

REVOKE INSERT, UPDATE, DELETE ON public.public_services_cache FROM authenticated, anon;
GRANT ALL ON public.public_services_cache TO service_role;

DROP POLICY IF EXISTS psc_service_insert ON public.public_services_cache;
CREATE POLICY psc_service_insert ON public.public_services_cache
  FOR INSERT TO service_role WITH CHECK (true);
DROP POLICY IF EXISTS psc_service_update ON public.public_services_cache;
CREATE POLICY psc_service_update ON public.public_services_cache
  FOR UPDATE TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS psc_service_delete ON public.public_services_cache;
CREATE POLICY psc_service_delete ON public.public_services_cache
  FOR DELETE TO service_role USING (true);

DROP VIEW IF EXISTS public.marketplace_shops;

CREATE VIEW public.marketplace_shops
WITH (security_invoker = off) AS
SELECT id, slug, name, business_type, logo_url, cover_url, primary_color, branding,
  address, city, state, zip, latitude, longitude, phone,
  whatsapp_status,
  instagram_url, facebook_url, tiktok_url, website_url, public_domain,
  business_hours, marketplace_premium, created_at, updated_at, amenities, payment_methods
FROM public.shops
WHERE marketplace_visible = true AND plan_status = 'active';

GRANT SELECT ON public.marketplace_shops TO anon, authenticated;

REVOKE SELECT (commission_pct) ON public.professionals FROM authenticated, anon;
REVOKE SELECT (commission_pct) ON public.services FROM authenticated, anon;

CREATE OR REPLACE FUNCTION public.list_professionals_admin(_shop_id uuid)
RETURNS SETOF public.professionals
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_shop_owner(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  RETURN QUERY
    SELECT p.* FROM public.professionals p
    WHERE p.shop_id = _shop_id
    ORDER BY p.created_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.list_services_admin(_shop_id uuid)
RETURNS SETOF public.services
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_shop_owner(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  RETURN QUERY
    SELECT s.* FROM public.services s
    WHERE s.shop_id = _shop_id
    ORDER BY s.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_professionals_admin(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_services_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_professionals_admin(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_services_admin(uuid) TO authenticated;