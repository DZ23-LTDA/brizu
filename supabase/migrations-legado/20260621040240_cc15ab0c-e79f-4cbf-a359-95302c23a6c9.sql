CREATE TABLE public.cash_movements (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  session_id UUID NOT NULL REFERENCES public.cash_register_sessions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('sangria','suprimento')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  reason TEXT,
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_cash_movements_session ON public.cash_movements(session_id);
CREATE INDEX idx_cash_movements_shop ON public.cash_movements(shop_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.cash_movements TO authenticated;
GRANT ALL ON public.cash_movements TO service_role;

ALTER TABLE public.cash_movements ENABLE ROW LEVEL SECURITY;

CREATE POLICY "shop members manage cash movements"
ON public.cash_movements FOR ALL
USING (public.is_shop_member(shop_id, auth.uid()))
WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

CREATE TRIGGER update_cash_movements_updated_at
BEFORE UPDATE ON public.cash_movements
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();