-- =============================================================================
-- BRIZU — INVENTÁRIO DA PLATAFORMA (para o Admin Master da DZ23, via servidor)
--
-- Cópia fiel da migração legada 20261122090000_platform_inventory_contract, a
-- mais nova do Barber, que ainda não tinha chegado à produção em 2026-11-23.
-- Só o servidor (service_role) executa. O filtro "só barbearia" sai na etapa
-- multi-ramo do Brizu.
-- =============================================================================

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

-- O original revogava só de PUBLIC. Na produção isso basta (as regras padrão de lá
-- não dão EXECUTE a anon/authenticated), mas num Supabase com outras regras padrão
-- a função (SECURITY DEFINER, lista todas as lojas) ficaria aberta. Aqui revoga
-- de todos explicitamente, sem depender das regras padrão do banco de destino.
REVOKE ALL ON FUNCTION public.dz23_platform_inventory() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dz23_platform_inventory() TO service_role;
