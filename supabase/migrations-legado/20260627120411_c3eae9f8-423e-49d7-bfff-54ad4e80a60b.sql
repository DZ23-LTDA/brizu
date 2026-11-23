
-- 1. Create shop_secrets table
CREATE TABLE public.shop_secrets (
  shop_id UUID PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  evolution_webhook_secret TEXT,
  ai_system_prompt TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Grants — NO anon, NO authenticated (segredos só via service_role/RPC)
GRANT ALL ON public.shop_secrets TO service_role;

-- 3. Enable RLS
ALTER TABLE public.shop_secrets ENABLE ROW LEVEL SECURITY;

-- 4. Policy: only owner can read/write via authenticated role (defense in depth — sem GRANT, mas se algum dia for concedido, fica restrito)
CREATE POLICY "Shop owners manage own secrets"
  ON public.shop_secrets
  FOR ALL
  TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));

-- 5. updated_at trigger
CREATE TRIGGER update_shop_secrets_updated_at
  BEFORE UPDATE ON public.shop_secrets
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 6. Migrate existing data
INSERT INTO public.shop_secrets (shop_id, evolution_webhook_secret, ai_system_prompt)
SELECT id, evolution_webhook_secret, ai_system_prompt
FROM public.shops
WHERE evolution_webhook_secret IS NOT NULL OR ai_system_prompt IS NOT NULL
ON CONFLICT (shop_id) DO NOTHING;

-- 7. Drop columns from shops
ALTER TABLE public.shops DROP COLUMN IF EXISTS evolution_webhook_secret;
ALTER TABLE public.shops DROP COLUMN IF EXISTS ai_system_prompt;
