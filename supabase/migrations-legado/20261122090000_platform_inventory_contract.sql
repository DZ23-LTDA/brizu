-- Contrato interno, somente leitura, consumido pelo Admin Master do DZ23.
-- Não devolve telefone, e-mail, CNPJ, owner_id ou qualquer dado de cliente.
CREATE OR REPLACE FUNCTION public.dz23_platform_inventory()
RETURNS TABLE(
  id uuid,
  name text,
  vertical text,
  status text,
  services integer,
  professionals integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    shop.id,
    shop.name,
    coalesce(shop.business_type, 'barbearia') AS vertical,
    coalesce(shop.plan_status, 'unknown') AS status,
    (SELECT count(*)::integer FROM public.services service WHERE service.shop_id = shop.id) AS services,
    (SELECT count(*)::integer FROM public.professionals professional WHERE professional.shop_id = shop.id) AS professionals
  FROM public.shops AS shop
  WHERE shop.business_type = 'barbearia'
  ORDER BY shop.name, shop.id;
$$;

REVOKE ALL ON FUNCTION public.dz23_platform_inventory() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dz23_platform_inventory() TO service_role;
