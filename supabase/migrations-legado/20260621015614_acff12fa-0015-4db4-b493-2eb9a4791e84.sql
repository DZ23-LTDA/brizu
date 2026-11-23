
-- ============================================================
-- FASE 1: REVENUE PROTECTION
-- ============================================================
ALTER TABLE public.barber_no_show_events
  ADD COLUMN IF NOT EXISTS stripe_payment_intent_id TEXT,
  ADD COLUMN IF NOT EXISTS stripe_error TEXT,
  ADD COLUMN IF NOT EXISTS charged_at TIMESTAMPTZ;

-- charge_status já existe; padroniza default
ALTER TABLE public.barber_no_show_events
  ALTER COLUMN charge_status SET DEFAULT 'pending';

ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT,
  ADD COLUMN IF NOT EXISTS default_payment_method_id TEXT;

-- ============================================================
-- FASE 2: SOFIA EXECUTÁVEL
-- ============================================================
CREATE TABLE IF NOT EXISTS public.sofia_actions (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('campaign_dormant','campaign_at_risk','campaign_birthday','campaign_low_occupancy','custom')),
  title TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','executing','succeeded','failed','canceled')),
  result JSONB,
  executed_at TIMESTAMPTZ,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.sofia_actions TO authenticated;
GRANT ALL ON public.sofia_actions TO service_role;

ALTER TABLE public.sofia_actions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "sofia_actions_select" ON public.sofia_actions
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));

CREATE POLICY "sofia_actions_insert" ON public.sofia_actions
  FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));

CREATE POLICY "sofia_actions_update" ON public.sofia_actions
  FOR UPDATE TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));

CREATE POLICY "sofia_actions_delete" ON public.sofia_actions
  FOR DELETE TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()));

CREATE TRIGGER trg_sofia_actions_updated BEFORE UPDATE ON public.sofia_actions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ============================================================
-- FASE 3: CLIENT INTELLIGENCE (view)
-- ============================================================
CREATE OR REPLACE VIEW public.client_intelligence AS
SELECT
  c.id AS client_id,
  c.shop_id,
  c.name,
  c.phone,
  c.reliability_score,
  COALESCE(SUM(a.price) FILTER (WHERE a.status='completed'), 0)::numeric AS ltv,
  COALESCE(AVG(a.price) FILTER (WHERE a.status='completed'), 0)::numeric AS ticket_medio,
  COUNT(*) FILTER (WHERE a.status='completed')::int AS visits,
  MAX(a.starts_at) FILTER (WHERE a.status='completed') AS last_visit,
  CASE
    WHEN COALESCE(SUM(a.price) FILTER (WHERE a.status='completed'),0) >= 1000
         AND MAX(a.starts_at) FILTER (WHERE a.status='completed') > now() - interval '60 days'
      THEN 'vip'
    WHEN COUNT(*) FILTER (WHERE a.status='completed') >= 5
         AND MAX(a.starts_at) FILTER (WHERE a.status='completed') > now() - interval '45 days'
      THEN 'frequente'
    WHEN COUNT(*) FILTER (WHERE a.status='completed') <= 1
         AND c.created_at > now() - interval '30 days'
      THEN 'novo'
    WHEN COALESCE(c.reliability_score, 100) < 60
      THEN 'em_risco'
    WHEN MAX(a.starts_at) FILTER (WHERE a.status='completed') < now() - interval '60 days'
      THEN 'dormente'
    ELSE 'ativo'
  END AS segment
FROM public.clients c
LEFT JOIN public.appointments a ON a.client_id = c.id
GROUP BY c.id;

GRANT SELECT ON public.client_intelligence TO authenticated;
GRANT SELECT ON public.client_intelligence TO service_role;

-- ============================================================
-- FASE 4: FIDELIDADE (resgate)
-- ============================================================
ALTER TABLE public.loyalty_rewards
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'discount' CHECK (kind IN ('discount','service','product','cashback')),
  ADD COLUMN IF NOT EXISTS discount_pct NUMERIC,
  ADD COLUMN IF NOT EXISTS service_id UUID REFERENCES public.services(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.loyalty_redemptions (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  reward_id UUID NOT NULL REFERENCES public.loyalty_rewards(id) ON DELETE RESTRICT,
  appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  points_spent INT NOT NULL DEFAULT 0,
  cashback_spent_cents INT NOT NULL DEFAULT 0,
  applied_value_cents INT NOT NULL DEFAULT 0,
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.loyalty_redemptions TO authenticated;
GRANT ALL ON public.loyalty_redemptions TO service_role;

ALTER TABLE public.loyalty_redemptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "loyalty_redemptions_select" ON public.loyalty_redemptions
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));

CREATE POLICY "loyalty_redemptions_insert" ON public.loyalty_redemptions
  FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

CREATE POLICY "loyalty_redemptions_update" ON public.loyalty_redemptions
  FOR UPDATE TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));

CREATE POLICY "loyalty_redemptions_delete" ON public.loyalty_redemptions
  FOR DELETE TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()));

-- ============================================================
-- FASE 5: FINANCEIRO ENTERPRISE
-- ============================================================
CREATE TABLE IF NOT EXISTS public.cash_register_sessions (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  opened_by UUID NOT NULL,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_by UUID,
  closed_at TIMESTAMPTZ,
  opening_amount_cents INT NOT NULL DEFAULT 0,
  closing_amount_cents INT,
  expected_amount_cents INT,
  difference_cents INT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.cash_register_sessions TO authenticated;
GRANT ALL ON public.cash_register_sessions TO service_role;

ALTER TABLE public.cash_register_sessions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "cash_sessions_select" ON public.cash_register_sessions
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));

CREATE POLICY "cash_sessions_insert" ON public.cash_register_sessions
  FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

CREATE POLICY "cash_sessions_update" ON public.cash_register_sessions
  FOR UPDATE TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

CREATE TRIGGER trg_cash_sessions_updated BEFORE UPDATE ON public.cash_register_sessions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE UNIQUE INDEX IF NOT EXISTS uq_one_open_cash_session_per_shop
  ON public.cash_register_sessions (shop_id) WHERE status = 'open';

ALTER TABLE public.finance_entries
  ADD COLUMN IF NOT EXISTS cash_session_id UUID REFERENCES public.cash_register_sessions(id) ON DELETE SET NULL;

-- Estender trigger on_appointment_completed para criar commissions automaticamente
CREATE OR REPLACE FUNCTION public.on_appointment_completed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _points int;
  _cat_id uuid;
  _pct numeric;
  _commission numeric;
BEGIN
  IF NEW.status = 'completed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'completed') THEN
    -- Loyalty: 1 point per R$ 1 spent
    IF NEW.client_id IS NOT NULL AND NEW.price IS NOT NULL AND NEW.price > 0 THEN
      _points := GREATEST(1, floor(NEW.price)::int);
      INSERT INTO public.loyalty_transactions (
        shop_id, client_id, kind, points_delta, cashback_delta_cents, reason, appointment_id
      ) VALUES (
        NEW.shop_id, NEW.client_id, 'earn_points', _points, 0,
        'Atendimento concluído', NEW.id
      );
    END IF;

    -- Finance income entry
    IF NEW.price IS NOT NULL AND NEW.price > 0 THEN
      SELECT id INTO _cat_id FROM public.finance_categories
        WHERE shop_id = NEW.shop_id AND kind = 'income' AND lower(name) = 'serviços'
        LIMIT 1;
      IF _cat_id IS NULL THEN
        INSERT INTO public.finance_categories (shop_id, name, kind, color)
          VALUES (NEW.shop_id, 'Serviços', 'income', '#10b981')
          ON CONFLICT (shop_id, name, kind) DO UPDATE SET active = true
          RETURNING id INTO _cat_id;
      END IF;
      INSERT INTO public.finance_entries (
        shop_id, category_id, kind, amount_cents, description, entry_date, appointment_id
      ) VALUES (
        NEW.shop_id, _cat_id, 'income', (NEW.price * 100)::int,
        'Atendimento concluído', NEW.starts_at::date, NEW.id
      );
    END IF;

    -- Commission automation
    IF NEW.professional_id IS NOT NULL AND NEW.price IS NOT NULL AND NEW.price > 0 THEN
      SELECT commission_pct INTO _pct FROM public.professionals WHERE id = NEW.professional_id;
      IF _pct IS NOT NULL AND _pct > 0 THEN
        _commission := round((NEW.price * _pct / 100.0)::numeric, 2);
        INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status)
        VALUES (NEW.shop_id, NEW.professional_id, NEW.id, _commission, 'pending')
        ON CONFLICT DO NOTHING;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

-- Unique on (appointment_id) to keep idempotent commission insertion
CREATE UNIQUE INDEX IF NOT EXISTS uq_commissions_appointment ON public.commissions (appointment_id);
