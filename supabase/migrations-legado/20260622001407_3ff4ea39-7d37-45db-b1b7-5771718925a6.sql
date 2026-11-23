
ALTER TABLE public.mp_subscriptions
  ADD COLUMN IF NOT EXISTS shop_id UUID REFERENCES public.shops(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS plan TEXT,
  ADD COLUMN IF NOT EXISTS cycle TEXT,
  ADD COLUMN IF NOT EXISTS value_cents INTEGER;

CREATE INDEX IF NOT EXISTS idx_mp_subscriptions_shop ON public.mp_subscriptions(shop_id);
