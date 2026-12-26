-- 20261124003374: excluir serviço ou produto que já foi vendido numa comanda fechada
--
-- Antes: a chave de comanda_items manda zerar o vínculo quando o cadastro é excluído (ON DELETE SET NULL), mas a
-- trava dos itens recusava qualquer alteração em comanda fechada ou cancelada. A exclusão parava com "comanda is not
-- open", e o cadastro usado uma vez não saía mais.
--
-- Agora: a trava aceita UMA alteração em comanda que não está aberta, o zeramento do vínculo com um cadastro que já
-- não existe, sem mudar mais nada do item. Nome, preço, quantidade e total ficam como foram cobrados. E os dois
-- gatilhos que refazem o total só rodam quando algo que entra na conta muda: um recusa comanda que não está aberta, e
-- o outro soma sem o desconto e mexeria no valor fechado.
--
-- Não muda: serviço com agendamento continua protegido pela chave de appointments (RESTRICT).
-- Desfazer: docs/deploy/rollback/20261124003374-desfaz-excluir-cadastro-usado-em-comanda.sql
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

  -- o cadastro foi excluído e a chave zera o vínculo: quando ela roda, a linha do cadastro já não existe. Com o
  -- cadastro ainda lá, zerar o vínculo é adulteração e cai na regra de baixo
  IF TG_OP = 'UPDATE'
     AND to_jsonb(NEW) <> to_jsonb(OLD)
     AND to_jsonb(NEW) - 'service_id' - 'product_id' = to_jsonb(OLD) - 'service_id' - 'product_id'
     AND (NEW.service_id IS NOT DISTINCT FROM OLD.service_id
          OR (NEW.service_id IS NULL AND NOT EXISTS (SELECT 1 FROM public.services AS s WHERE s.id = OLD.service_id)))
     AND (NEW.product_id IS NOT DISTINCT FROM OLD.product_id
          OR (NEW.product_id IS NULL AND NOT EXISTS (SELECT 1 FROM public.products AS p WHERE p.id = OLD.product_id)))
  THEN
    RETURN NEW;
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

DROP TRIGGER comanda_items_recalc ON public.comanda_items;
CREATE TRIGGER comanda_items_recalc
  AFTER INSERT OR DELETE OR UPDATE OF comanda_id, shop_id, unit_price_cents, quantity, total_cents ON public.comanda_items
  FOR EACH ROW EXECUTE FUNCTION public.recalc_comanda_total();
DROP TRIGGER refresh_open_comanda_total ON public.comanda_items;
CREATE TRIGGER refresh_open_comanda_total
  AFTER INSERT OR DELETE OR UPDATE OF comanda_id, shop_id, unit_price_cents, quantity, total_cents ON public.comanda_items
  FOR EACH ROW EXECUTE FUNCTION private.refresh_open_comanda_total();

COMMIT;
