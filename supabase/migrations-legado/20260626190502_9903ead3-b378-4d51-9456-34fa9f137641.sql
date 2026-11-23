ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS cashback_pct NUMERIC(5,2) NOT NULL DEFAULT 2.00;

COMMENT ON COLUMN public.shops.cashback_pct IS
  'Percentual de cashback creditado automaticamente ao cliente por serviço concluído. Ex: 2.00 = 2%.';

CREATE OR REPLACE FUNCTION public.on_appointment_completed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _points int;
  _cat_id uuid;
  _prof_pct numeric;
  _svc_pct numeric;
  _pct numeric;
  _commission numeric;
  _cashback_pct numeric;
  _cashback_cents int;
BEGIN
  IF NEW.status = 'completed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'completed') THEN
    IF NEW.client_id IS NOT NULL AND NEW.price IS NOT NULL AND NEW.price > 0 THEN
      _points := GREATEST(1, floor(NEW.price)::int);
      SELECT cashback_pct INTO _cashback_pct FROM public.shops WHERE id = NEW.shop_id;
      _cashback_cents := ROUND((NEW.price * 100) * (COALESCE(_cashback_pct, 0) / 100.0))::int;
      INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, cashback_delta_cents, reason, appointment_id)
      VALUES (NEW.shop_id, NEW.client_id, 'earn_points', _points, COALESCE(_cashback_cents, 0), 'Atendimento concluído', NEW.id);
    END IF;
    IF NEW.price IS NOT NULL AND NEW.price > 0 THEN
      SELECT id INTO _cat_id FROM public.finance_categories WHERE shop_id = NEW.shop_id AND kind = 'income' AND lower(name) = 'serviços' LIMIT 1;
      IF _cat_id IS NULL THEN
        INSERT INTO public.finance_categories (shop_id, name, kind, color) VALUES (NEW.shop_id, 'Serviços', 'income', '#10b981')
          ON CONFLICT (shop_id, name, kind) DO UPDATE SET active = true RETURNING id INTO _cat_id;
      END IF;
      INSERT INTO public.finance_entries (shop_id, category_id, kind, amount_cents, description, entry_date, appointment_id)
      VALUES (NEW.shop_id, _cat_id, 'income', (NEW.price * 100)::int, 'Atendimento concluído', NEW.starts_at::date, NEW.id);
    END IF;
    IF NEW.professional_id IS NOT NULL AND NEW.price IS NOT NULL AND NEW.price > 0 THEN
      SELECT commission_pct INTO _prof_pct FROM public.professionals WHERE id = NEW.professional_id;
      IF NEW.service_id IS NOT NULL THEN
        SELECT commission_pct INTO _svc_pct FROM public.services WHERE id = NEW.service_id;
      END IF;
      _pct := COALESCE(_svc_pct, _prof_pct);
      IF _pct IS NOT NULL AND _pct > 0 THEN
        _commission := round((NEW.price * _pct / 100.0)::numeric, 2);
        INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status)
        VALUES (NEW.shop_id, NEW.professional_id, NEW.id, _commission, 'pending') ON CONFLICT DO NOTHING;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;