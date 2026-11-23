
-- 1. Auto-grant master roles to zodyprado@gmail.com on signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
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

  IF lower(NEW.email) = 'zodyprado@gmail.com' THEN
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'super_admin') ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'owner') ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'admin') ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

-- Grant retroactively if user already exists
DO $$
DECLARE _uid uuid;
BEGIN
  SELECT id INTO _uid FROM auth.users WHERE lower(email) = 'zodyprado@gmail.com' LIMIT 1;
  IF _uid IS NOT NULL THEN
    INSERT INTO public.user_roles (user_id, role) VALUES (_uid, 'super_admin') ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role) VALUES (_uid, 'owner') ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role) VALUES (_uid, 'admin') ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- 2. Trigger: on appointment completion, auto-create loyalty tx + finance income
CREATE OR REPLACE FUNCTION public.on_appointment_completed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _points int;
  _cat_id uuid;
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
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_appt_completed ON public.appointments;
CREATE TRIGGER trg_appt_completed
AFTER INSERT OR UPDATE OF status ON public.appointments
FOR EACH ROW EXECUTE FUNCTION public.on_appointment_completed();
