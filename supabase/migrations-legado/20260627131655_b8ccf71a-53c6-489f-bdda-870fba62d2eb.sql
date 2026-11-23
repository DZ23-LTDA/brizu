
CREATE OR REPLACE FUNCTION public.clients_guard_sensitive_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.shop_id IS NOT NULL AND public.is_shop_member(NEW.shop_id, auth.uid()) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.loyalty_points := 0;
    NEW.cashback_balance := 0;
    NEW.reliability_score := COALESCE(NEW.reliability_score, 100);
    NEW.total_no_shows := 0;
  ELSIF TG_OP = 'UPDATE' THEN
    NEW.loyalty_points    := OLD.loyalty_points;
    NEW.cashback_balance  := OLD.cashback_balance;
    NEW.reliability_score := OLD.reliability_score;
    NEW.total_no_shows    := OLD.total_no_shows;
    NEW.shop_id           := OLD.shop_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_clients_guard_sensitive ON public.clients;
CREATE TRIGGER trg_clients_guard_sensitive
BEFORE INSERT OR UPDATE ON public.clients
FOR EACH ROW EXECUTE FUNCTION public.clients_guard_sensitive_columns();
