
CREATE OR REPLACE FUNCTION public.apply_loyalty_tx()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  -- Garante que a conta exista antes do UPDATE (evita CHECK em INSERT com delta negativo)
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents)
  VALUES (NEW.shop_id, NEW.client_id, 0, 0)
  ON CONFLICT (shop_id, client_id) DO NOTHING;

  UPDATE public.loyalty_accounts
     SET points = points + NEW.points_delta,
         cashback_cents = cashback_cents + NEW.cashback_delta_cents,
         updated_at = now()
   WHERE shop_id = NEW.shop_id AND client_id = NEW.client_id;

  RETURN NEW;
END;
$function$;
