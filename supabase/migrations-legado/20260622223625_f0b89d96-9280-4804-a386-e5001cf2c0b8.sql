
-- BLOCO 04 — Portfólio antes/depois
CREATE TABLE IF NOT EXISTS public.shop_portfolio (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  professional_id UUID REFERENCES public.professionals(id) ON DELETE SET NULL,
  service_id UUID REFERENCES public.services(id) ON DELETE SET NULL,
  title TEXT,
  description TEXT,
  before_url TEXT NOT NULL,
  after_url TEXT NOT NULL,
  before_path TEXT,
  after_path TEXT,
  is_featured BOOLEAN NOT NULL DEFAULT false,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_shop_portfolio_shop ON public.shop_portfolio(shop_id, sort_order DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_portfolio_featured ON public.shop_portfolio(shop_id, is_featured) WHERE is_featured = true;
CREATE INDEX IF NOT EXISTS idx_shop_portfolio_prof ON public.shop_portfolio(professional_id);

GRANT SELECT ON public.shop_portfolio TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shop_portfolio TO authenticated;
GRANT ALL ON public.shop_portfolio TO service_role;

ALTER TABLE public.shop_portfolio ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can view portfolio" ON public.shop_portfolio
  FOR SELECT USING (true);

CREATE POLICY "Shop members manage portfolio" ON public.shop_portfolio
  FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

DROP TRIGGER IF EXISTS trg_shop_portfolio_updated_at ON public.shop_portfolio;
CREATE TRIGGER trg_shop_portfolio_updated_at
  BEFORE UPDATE ON public.shop_portfolio
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- BLOCO 06 — Amenities (JSONB no shops)
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS amenities JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_shops_amenities ON public.shops USING GIN (amenities);

-- BLOCO 11 — Galeria Enterprise (categorias + destaque + vídeo)
ALTER TABLE public.shop_photos
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'ambiente',
  ADD COLUMN IF NOT EXISTS is_featured BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS media_type TEXT NOT NULL DEFAULT 'image';

-- Validação leve por trigger (evita CHECK rígido se valores futuros forem adicionados)
CREATE OR REPLACE FUNCTION public.validate_shop_photo_category()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.category NOT IN ('ambiente','equipe','trabalhos','produtos','eventos','videos') THEN
    RAISE EXCEPTION 'invalid shop_photos.category: %', NEW.category;
  END IF;
  IF NEW.media_type NOT IN ('image','video') THEN
    RAISE EXCEPTION 'invalid shop_photos.media_type: %', NEW.media_type;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_shop_photos_validate ON public.shop_photos;
CREATE TRIGGER trg_shop_photos_validate
  BEFORE INSERT OR UPDATE ON public.shop_photos
  FOR EACH ROW EXECUTE FUNCTION public.validate_shop_photo_category();

CREATE INDEX IF NOT EXISTS idx_shop_photos_category ON public.shop_photos(shop_id, category, sort_order);

-- BLOCO 07 — KPIs públicos (view)
CREATE OR REPLACE VIEW public.shop_public_kpis
WITH (security_invoker = true)
AS
SELECT
  s.id AS shop_id,
  s.slug,
  EXTRACT(YEAR FROM age(now(), s.created_at))::int AS years_in_business,
  COALESCE((SELECT COUNT(DISTINCT a.client_id) FROM public.appointments a
            WHERE a.shop_id = s.id AND a.status = 'completed'), 0)::int AS clients_served,
  COALESCE((SELECT COUNT(*) FROM public.appointments a
            WHERE a.shop_id = s.id AND a.status = 'completed'), 0)::int AS appointments_completed,
  COALESCE((SELECT COUNT(*) FROM public.professionals p
            WHERE p.shop_id = s.id AND p.active = true), 0)::int AS active_professionals,
  COALESCE((SELECT COUNT(*) FROM public.shop_reviews r WHERE r.shop_id = s.id), 0)::int AS reviews_count,
  COALESCE((SELECT ROUND(AVG(r.rating)::numeric, 2) FROM public.shop_reviews r WHERE r.shop_id = s.id), 0)::numeric AS avg_rating
FROM public.shops s;

GRANT SELECT ON public.shop_public_kpis TO anon, authenticated;
