-- 1. closure fields
ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_by uuid;

-- 2. conversation_tags catalog
CREATE TABLE IF NOT EXISTS public.conversation_tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name text NOT NULL,
  color text NOT NULL DEFAULT '#64748b',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, name)
);
CREATE INDEX IF NOT EXISTS idx_conversation_tags_shop ON public.conversation_tags(shop_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.conversation_tags TO authenticated;
GRANT ALL ON public.conversation_tags TO service_role;
ALTER TABLE public.conversation_tags ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tags_member_all" ON public.conversation_tags FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER trg_conversation_tags_updated_at BEFORE UPDATE ON public.conversation_tags
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 3. sofia_global_config (1:1 por shop)
CREATE TABLE IF NOT EXISTS public.sofia_global_config (
  shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  system_prompt text,
  persona text,
  tone text,
  behavior text,
  rules text,
  company_context text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sofia_global_config TO authenticated;
GRANT ALL ON public.sofia_global_config TO service_role;
ALTER TABLE public.sofia_global_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY "sofia_cfg_member_all" ON public.sofia_global_config FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER trg_sofia_cfg_updated_at BEFORE UPDATE ON public.sofia_global_config
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 4. integration_logs
CREATE TABLE IF NOT EXISTS public.integration_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  provider text NOT NULL,
  kind text,
  event text NOT NULL,
  status text NOT NULL CHECK (status IN ('ok','error','info','warn')),
  error text,
  payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_integration_logs_shop_created ON public.integration_logs(shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_integration_logs_provider ON public.integration_logs(shop_id, provider, created_at DESC);
GRANT SELECT ON public.integration_logs TO authenticated;
GRANT ALL ON public.integration_logs TO service_role;
ALTER TABLE public.integration_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "intlogs_member_select" ON public.integration_logs FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "intlogs_member_insert" ON public.integration_logs FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));