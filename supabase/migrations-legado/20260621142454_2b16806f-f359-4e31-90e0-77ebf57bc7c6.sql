
-- 1) support_departments
CREATE TABLE public.support_departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name text NOT NULL,
  color text NOT NULL DEFAULT '#3b82f6',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, name)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.support_departments TO authenticated;
GRANT ALL ON public.support_departments TO service_role;
ALTER TABLE public.support_departments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "dept_members_all" ON public.support_departments
  FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER trg_dept_updated BEFORE UPDATE ON public.support_departments
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE INDEX idx_dept_shop ON public.support_departments(shop_id);

-- 2) whatsapp_conversations: AI + priority + assignment
ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS ai_score int,
  ADD COLUMN IF NOT EXISTS ai_temperature text CHECK (ai_temperature IN ('cold','warm','hot')),
  ADD COLUMN IF NOT EXISTS ai_tier text CHECK (ai_tier IN ('bronze','silver','gold','black')),
  ADD COLUMN IF NOT EXISTS ai_memory_summary text,
  ADD COLUMN IF NOT EXISTS ai_last_analyzed_at timestamptz,
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('baixo','normal','medio','alto','critico')),
  ADD COLUMN IF NOT EXISTS department_id uuid REFERENCES public.support_departments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS assigned_professional_id uuid REFERENCES public.professionals(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_wa_conv_priority ON public.whatsapp_conversations(shop_id, priority);
CREATE INDEX IF NOT EXISTS idx_wa_conv_dept ON public.whatsapp_conversations(department_id);
CREATE INDEX IF NOT EXISTS idx_wa_conv_assigned_pro ON public.whatsapp_conversations(assigned_professional_id);
CREATE INDEX IF NOT EXISTS idx_wa_conv_ai_temp ON public.whatsapp_conversations(shop_id, ai_temperature, ai_score DESC);

-- 3) Seed default departments for every existing shop
INSERT INTO public.support_departments (shop_id, name, color)
SELECT s.id, d.name, d.color
FROM public.shops s
CROSS JOIN (VALUES
  ('Atendimento', '#3b82f6'),
  ('Financeiro', '#10b981'),
  ('Cobrança', '#f59e0b')
) AS d(name, color)
ON CONFLICT (shop_id, name) DO NOTHING;
