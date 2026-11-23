
CREATE TABLE public.integration_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  kind text NOT NULL,
  provider text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  is_default boolean NOT NULL DEFAULT false,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret_refs jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_status text,
  last_checked_at timestamptz,
  last_error text,
  usage_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, kind, provider)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.integration_providers TO authenticated;
GRANT ALL ON public.integration_providers TO service_role;
ALTER TABLE public.integration_providers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "members read providers" ON public.integration_providers
  FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "owners manage providers" ON public.integration_providers
  FOR ALL TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));
CREATE INDEX idx_integ_prov_shop_kind ON public.integration_providers(shop_id, kind);
CREATE TRIGGER trg_integ_prov_updated BEFORE UPDATE ON public.integration_providers
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
