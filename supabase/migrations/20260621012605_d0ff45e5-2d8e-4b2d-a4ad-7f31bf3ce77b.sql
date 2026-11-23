
-- ============ Loyalty ============
CREATE TABLE public.loyalty_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  points INT NOT NULL DEFAULT 0,
  cashback_cents INT NOT NULL DEFAULT 0,
  tier TEXT NOT NULL DEFAULT 'bronze' CHECK (tier IN ('bronze','silver','gold','vip')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(shop_id, client_id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.loyalty_accounts TO authenticated;
GRANT ALL ON public.loyalty_accounts TO service_role;
ALTER TABLE public.loyalty_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "loyalty_acc_members" ON public.loyalty_accounts FOR ALL
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

CREATE TABLE public.loyalty_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('earn_points','redeem_points','earn_cashback','redeem_cashback','adjust')),
  points_delta INT NOT NULL DEFAULT 0,
  cashback_delta_cents INT NOT NULL DEFAULT 0,
  reason TEXT,
  appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_loyalty_tx_client ON public.loyalty_transactions(client_id, created_at DESC);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.loyalty_transactions TO authenticated;
GRANT ALL ON public.loyalty_transactions TO service_role;
ALTER TABLE public.loyalty_transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "loyalty_tx_members" ON public.loyalty_transactions FOR ALL
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

CREATE TABLE public.loyalty_rewards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  cost_points INT NOT NULL DEFAULT 0,
  cost_cashback_cents INT NOT NULL DEFAULT 0,
  min_tier TEXT NOT NULL DEFAULT 'bronze' CHECK (min_tier IN ('bronze','silver','gold','vip')),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.loyalty_rewards TO authenticated;
GRANT ALL ON public.loyalty_rewards TO service_role;
ALTER TABLE public.loyalty_rewards ENABLE ROW LEVEL SECURITY;
CREATE POLICY "loyalty_rew_members" ON public.loyalty_rewards FOR ALL
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

-- Trigger to keep loyalty_accounts in sync
CREATE OR REPLACE FUNCTION public.apply_loyalty_tx()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents)
  VALUES (NEW.shop_id, NEW.client_id, NEW.points_delta, NEW.cashback_delta_cents)
  ON CONFLICT (shop_id, client_id) DO UPDATE SET
    points = public.loyalty_accounts.points + NEW.points_delta,
    cashback_cents = public.loyalty_accounts.cashback_cents + NEW.cashback_delta_cents,
    updated_at = now();
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_apply_loyalty_tx AFTER INSERT ON public.loyalty_transactions
  FOR EACH ROW EXECUTE FUNCTION public.apply_loyalty_tx();

-- ============ Finance ============
CREATE TABLE public.finance_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('income','expense')),
  color TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(shop_id, name, kind)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.finance_categories TO authenticated;
GRANT ALL ON public.finance_categories TO service_role;
ALTER TABLE public.finance_categories ENABLE ROW LEVEL SECURITY;
CREATE POLICY "fin_cat_members" ON public.finance_categories FOR ALL
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

CREATE TABLE public.finance_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  category_id UUID REFERENCES public.finance_categories(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('income','expense')),
  amount_cents INT NOT NULL CHECK (amount_cents > 0),
  description TEXT,
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  payment_method TEXT,
  appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_fin_entries_shop_date ON public.finance_entries(shop_id, entry_date DESC);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.finance_entries TO authenticated;
GRANT ALL ON public.finance_entries TO service_role;
ALTER TABLE public.finance_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY "fin_entries_members" ON public.finance_entries FOR ALL
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

CREATE TRIGGER trg_fin_entries_updated BEFORE UPDATE ON public.finance_entries
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
