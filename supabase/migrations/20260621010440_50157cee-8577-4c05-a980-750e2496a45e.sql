-- Reliability score column
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS reliability_score INTEGER NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS total_no_shows INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_completed INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_canceled INTEGER NOT NULL DEFAULT 0;

-- 1) No-show events
CREATE TABLE public.barber_no_show_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  appointment_id UUID NOT NULL REFERENCES public.appointments(id) ON DELETE CASCADE,
  client_id UUID REFERENCES public.clients(id) ON DELETE SET NULL,
  professional_id UUID REFERENCES public.professionals(id) ON DELETE SET NULL,
  service_id UUID REFERENCES public.services(id) ON DELETE SET NULL,
  scheduled_at TIMESTAMPTZ NOT NULL,
  service_value NUMERIC(10,2) NOT NULL DEFAULT 0,
  charge_percent INTEGER NOT NULL DEFAULT 0,
  charge_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  charge_status TEXT NOT NULL DEFAULT 'pending' CHECK (charge_status IN ('pending','registered','paid','waived','failed')),
  reason TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_bnse_shop ON public.barber_no_show_events(shop_id);
CREATE INDEX idx_bnse_client ON public.barber_no_show_events(client_id);
CREATE INDEX idx_bnse_appt ON public.barber_no_show_events(appointment_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.barber_no_show_events TO authenticated;
GRANT ALL ON public.barber_no_show_events TO service_role;
ALTER TABLE public.barber_no_show_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "members read no_show" ON public.barber_no_show_events
  FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "owners write no_show" ON public.barber_no_show_events
  FOR ALL TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));

CREATE TRIGGER trg_bnse_updated BEFORE UPDATE ON public.barber_no_show_events
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 2) Cancellation policies (per shop)
CREATE TABLE public.barber_cancellation_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL UNIQUE REFERENCES public.shops(id) ON DELETE CASCADE,
  free_window_hours INTEGER NOT NULL DEFAULT 24,
  partial_window_hours INTEGER NOT NULL DEFAULT 2,
  partial_percent INTEGER NOT NULL DEFAULT 50 CHECK (partial_percent BETWEEN 0 AND 100),
  no_show_percent INTEGER NOT NULL DEFAULT 100 CHECK (no_show_percent BETWEEN 0 AND 100),
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.barber_cancellation_policies TO authenticated;
GRANT ALL ON public.barber_cancellation_policies TO service_role;
ALTER TABLE public.barber_cancellation_policies ENABLE ROW LEVEL SECURITY;

CREATE POLICY "members read policies" ON public.barber_cancellation_policies
  FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "owners write policies" ON public.barber_cancellation_policies
  FOR ALL TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));

CREATE TRIGGER trg_bcp_updated BEFORE UPDATE ON public.barber_cancellation_policies
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 3) Waiting list
CREATE TABLE public.barber_waiting_list (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  service_id UUID REFERENCES public.services(id) ON DELETE SET NULL,
  professional_id UUID REFERENCES public.professionals(id) ON DELETE SET NULL,
  window_start TIMESTAMPTZ NOT NULL,
  window_end TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','offered','accepted','declined','expired','canceled')),
  offered_at TIMESTAMPTZ,
  offered_appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_bwl_shop_status ON public.barber_waiting_list(shop_id, status);
CREATE INDEX idx_bwl_window ON public.barber_waiting_list(window_start, window_end);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.barber_waiting_list TO authenticated;
GRANT ALL ON public.barber_waiting_list TO service_role;
ALTER TABLE public.barber_waiting_list ENABLE ROW LEVEL SECURITY;

CREATE POLICY "members read waiting" ON public.barber_waiting_list
  FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "members write waiting" ON public.barber_waiting_list
  FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

CREATE TRIGGER trg_bwl_updated BEFORE UPDATE ON public.barber_waiting_list
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 4) Reliability score trigger
CREATE OR REPLACE FUNCTION public.recalc_client_reliability()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _client_id UUID;
  _completed INT;
  _no_shows INT;
  _canceled INT;
  _score INT;
BEGIN
  _client_id := COALESCE(NEW.client_id, OLD.client_id);
  IF _client_id IS NULL THEN RETURN NEW; END IF;

  SELECT
    COUNT(*) FILTER (WHERE status = 'completed'),
    COUNT(*) FILTER (WHERE status = 'no_show'),
    COUNT(*) FILTER (WHERE status = 'canceled')
  INTO _completed, _no_shows, _canceled
  FROM public.appointments WHERE client_id = _client_id;

  -- Score: start 100, -15 per no-show, -3 per cancel, +1 per completed (max 100)
  _score := GREATEST(0, LEAST(100, 100 - (_no_shows * 15) - (_canceled * 3) + LEAST(_completed, 20)));

  UPDATE public.clients SET
    reliability_score = _score,
    total_no_shows = _no_shows,
    total_completed = _completed,
    total_canceled = _canceled,
    updated_at = now()
  WHERE id = _client_id;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_appt_reliability
  AFTER INSERT OR UPDATE OF status OR DELETE ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.recalc_client_reliability();

-- 5) Seed default policy for existing shops
INSERT INTO public.barber_cancellation_policies (shop_id)
SELECT id FROM public.shops
ON CONFLICT (shop_id) DO NOTHING;