
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS import_id uuid;
CREATE INDEX IF NOT EXISTS idx_shops_import_id ON public.shops(import_id);
CREATE INDEX IF NOT EXISTS idx_shops_source ON public.shops(source);

CREATE TABLE IF NOT EXISTS public.marketplace_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  filename text NOT NULL,
  total_rows int NOT NULL DEFAULT 0,
  success_rows int NOT NULL DEFAULT 0,
  error_rows int NOT NULL DEFAULT 0,
  duplicate_rows int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending',
  mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.marketplace_imports TO authenticated;
GRANT ALL ON public.marketplace_imports TO service_role;

ALTER TABLE public.marketplace_imports ENABLE ROW LEVEL SECURITY;

CREATE POLICY "super_admin manage marketplace_imports"
  ON public.marketplace_imports
  FOR ALL
  TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'));

CREATE TRIGGER update_marketplace_imports_updated_at
  BEFORE UPDATE ON public.marketplace_imports
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
