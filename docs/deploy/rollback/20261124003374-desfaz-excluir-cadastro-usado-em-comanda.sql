-- Desfaz 20261124003374 (excluir cadastro usado em comanda fechada). Não há dado a desfazer: vínculo já zerado fica
-- zerado. Volta o erro "comanda is not open" ao excluir serviço ou produto vendido numa comanda fechada.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION private.guard_open_comanda_item_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _comanda_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.comanda_id ELSE NEW.comanda_id END;
  _shop_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.shop_id ELSE NEW.shop_id END;
  _status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE'
     AND (NEW.comanda_id IS DISTINCT FROM OLD.comanda_id
          OR NEW.shop_id IS DISTINCT FROM OLD.shop_id) THEN
    RAISE EXCEPTION 'comanda item parent is immutable' USING ERRCODE = '22023';
  END IF;

  SELECT c.status INTO _status
    FROM public.comandas AS c
   WHERE c.id = _comanda_id AND c.shop_id = _shop_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'comanda not found for item' USING ERRCODE = '23503';
  END IF;
  IF _status IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION 'comanda is not open' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS comanda_items_recalc ON public.comanda_items;
CREATE TRIGGER comanda_items_recalc
  AFTER INSERT OR DELETE OR UPDATE ON public.comanda_items
  FOR EACH ROW EXECUTE FUNCTION public.recalc_comanda_total();
DROP TRIGGER IF EXISTS refresh_open_comanda_total ON public.comanda_items;
CREATE TRIGGER refresh_open_comanda_total
  AFTER INSERT OR DELETE OR UPDATE ON public.comanda_items
  FOR EACH ROW EXECUTE FUNCTION private.refresh_open_comanda_total();

COMMIT;
