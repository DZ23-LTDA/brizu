CREATE TABLE public.barber_schedule_blocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  professional_id UUID REFERENCES public.professionals(id) ON DELETE CASCADE,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  title TEXT NOT NULL DEFAULT 'Bloqueado',
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX idx_bsb_shop_range ON public.barber_schedule_blocks(shop_id, starts_at, ends_at);
CREATE INDEX idx_bsb_prof ON public.barber_schedule_blocks(professional_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.barber_schedule_blocks TO authenticated;
GRANT ALL ON public.barber_schedule_blocks TO service_role;
ALTER TABLE public.barber_schedule_blocks ENABLE ROW LEVEL SECURITY;

CREATE POLICY "members read blocks" ON public.barber_schedule_blocks
  FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "owners write blocks" ON public.barber_schedule_blocks
  FOR ALL TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));

CREATE TRIGGER trg_bsb_updated BEFORE UPDATE ON public.barber_schedule_blocks
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();