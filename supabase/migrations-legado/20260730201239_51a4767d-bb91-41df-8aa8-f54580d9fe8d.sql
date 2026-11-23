CREATE TABLE public.commissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  professional_id UUID NOT NULL REFERENCES public.professionals(id) ON DELETE CASCADE,
  appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  amount NUMERIC NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','canceled')),
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX commissions_shop_idx ON public.commissions(shop_id);
CREATE INDEX commissions_pro_idx ON public.commissions(professional_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.commissions TO authenticated;
GRANT ALL ON public.commissions TO service_role;
ALTER TABLE public.commissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Comm: members read"  ON public.commissions FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "Comm: owner write"   ON public.commissions FOR ALL    TO authenticated USING (public.is_shop_owner(shop_id, auth.uid())) WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));
CREATE TRIGGER trg_comm_updated BEFORE UPDATE ON public.commissions FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TABLE public.subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  plan_name TEXT NOT NULL,
  price NUMERIC NOT NULL DEFAULT 0,
  cycle TEXT NOT NULL DEFAULT 'monthly' CHECK (cycle IN ('weekly','monthly','quarterly','yearly')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','canceled')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  next_billing_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sub_shop_idx ON public.subscriptions(shop_id);
CREATE INDEX sub_client_idx ON public.subscriptions(client_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.subscriptions TO authenticated;
GRANT ALL ON public.subscriptions TO service_role;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Sub: members read"   ON public.subscriptions FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()) OR EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid()));
CREATE POLICY "Sub: members write"  ON public.subscriptions FOR ALL    TO authenticated USING (public.is_shop_member(shop_id, auth.uid())) WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER trg_sub_updated BEFORE UPDATE ON public.subscriptions FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
create table public.stripe_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  stripe_subscription_id text not null unique,
  stripe_customer_id text not null,
  product_id text not null,
  price_id text not null,
  status text not null default 'active',
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean default false,
  environment text not null default 'sandbox',
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create index idx_stripe_subs_user_id on public.stripe_subscriptions(user_id);
create index idx_stripe_subs_sub_id on public.stripe_subscriptions(stripe_subscription_id);
grant select on public.stripe_subscriptions to authenticated;
grant all on public.stripe_subscriptions to service_role;
alter table public.stripe_subscriptions enable row level security;
create policy "Users can view own plan"
  on public.stripe_subscriptions for select
  to authenticated
  using (auth.uid() = user_id);
create policy "Service role manages plans"
  on public.stripe_subscriptions for all
  to service_role
  using (true) with check (true);
create or replace function public.has_active_plan(user_uuid uuid, check_env text default 'sandbox')
returns boolean language sql security definer set search_path = public as $$
  select exists (
    select 1 from public.stripe_subscriptions
    where user_id = user_uuid
    and environment = check_env
    and (
      (status in ('active','trialing') and (current_period_end is null or current_period_end > now()))
      or (status = 'canceled' and current_period_end > now())
    )
  );
$$;
create trigger update_stripe_subscriptions_updated_at
before update on public.stripe_subscriptions
for each row execute function public.update_updated_at_column();
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS confirmation_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS reminder_24h_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS reminder_2h_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS survey_sent_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_appointments_reminders_scan
  ON public.appointments (starts_at)
  WHERE status IN ('pending','confirmed');
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS reliability_score INTEGER NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS total_no_shows INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_completed INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_canceled INTEGER NOT NULL DEFAULT 0;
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
INSERT INTO public.barber_cancellation_policies (shop_id)
SELECT id FROM public.shops
ON CONFLICT (shop_id) DO NOTHING;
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
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS recurrence_rule TEXT,
  ADD COLUMN IF NOT EXISTS recurrence_parent_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS check_in_token TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS checked_in_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_appt_recur_parent ON public.appointments(recurrence_parent_id);
CREATE INDEX IF NOT EXISTS idx_appt_checkin_token ON public.appointments(check_in_token);
CREATE OR REPLACE FUNCTION public.check_slot_conflict(
  _shop_id UUID,
  _professional_id UUID,
  _starts_at TIMESTAMPTZ,
  _ends_at TIMESTAMPTZ,
  _exclude_appt UUID DEFAULT NULL
) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND (_exclude_appt IS NULL OR id <> _exclude_appt)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id
      AND (professional_id IS NULL OR professional_id = _professional_id)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  )
$$;
UPDATE public.appointments
SET check_in_token = encode(gen_random_bytes(12), 'hex')
WHERE check_in_token IS NULL AND starts_at > now();
CREATE OR REPLACE FUNCTION public.set_checkin_token()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.check_in_token IS NULL THEN
    NEW.check_in_token := encode(gen_random_bytes(12), 'hex');
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_appt_checkin_token ON public.appointments;
CREATE TRIGGER trg_appt_checkin_token
  BEFORE INSERT ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.set_checkin_token();
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'super_admin';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'owner';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'manager';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'professional';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'customer';
CREATE OR REPLACE FUNCTION public.get_primary_role(_user_id uuid)
RETURNS public.app_role
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.user_roles
  WHERE user_id = _user_id
  ORDER BY CASE role::text
    WHEN 'super_admin' THEN 1
    WHEN 'owner' THEN 2
    WHEN 'admin' THEN 3
    WHEN 'manager' THEN 4
    WHEN 'professional' THEN 5
    WHEN 'customer' THEN 6
    WHEN 'user' THEN 7
    ELSE 99
  END
  LIMIT 1
$$;
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, phone, avatar_url)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name', ''),
    NEW.raw_user_meta_data ->> 'phone',
    NEW.raw_user_meta_data ->> 'avatar_url'
  ) ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'user') ON CONFLICT DO NOTHING;
  INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'customer') ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;