CREATE TABLE IF NOT EXISTS public.public_services_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid REFERENCES public.shops(id) ON DELETE CASCADE,
  service text NOT NULL,
  cache_key text NOT NULL,
  payload jsonb NOT NULL,
  source text,
  hits integer NOT NULL DEFAULT 0,
  last_hit_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, service, cache_key)
);
CREATE INDEX IF NOT EXISTS idx_psc_lookup ON public.public_services_cache(service, cache_key, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_psc_shop ON public.public_services_cache(shop_id, service);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.public_services_cache TO authenticated;
GRANT ALL ON public.public_services_cache TO service_role;
ALTER TABLE public.public_services_cache ENABLE ROW LEVEL SECURITY;

CREATE POLICY "psc_member_select" ON public.public_services_cache FOR SELECT TO authenticated
  USING (shop_id IS NULL OR public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "psc_member_write" ON public.public_services_cache FOR INSERT TO authenticated
  WITH CHECK (shop_id IS NULL OR public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "psc_member_update" ON public.public_services_cache FOR UPDATE TO authenticated
  USING (shop_id IS NULL OR public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (shop_id IS NULL OR public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "psc_member_delete" ON public.public_services_cache FOR DELETE TO authenticated
  USING (shop_id IS NULL OR public.is_shop_member(shop_id, auth.uid()));