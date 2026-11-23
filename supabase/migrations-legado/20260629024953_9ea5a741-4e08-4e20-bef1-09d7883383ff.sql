-- 1) Permite que visitantes anônimos leiam o cache global de serviços
--    (apenas linhas com shop_id IS NULL, sem dados sensíveis por loja).
DROP POLICY IF EXISTS psc_anon_global_select ON public.public_services_cache;
CREATE POLICY psc_anon_global_select
  ON public.public_services_cache
  FOR SELECT
  TO anon
  USING (shop_id IS NULL);

GRANT SELECT ON public.public_services_cache TO anon;

-- 2) Converte as views públicas de marketplace para security_invoker
--    (somente expõem contagens agregadas de profissionais/serviços/lojas;
--    nenhum PII é retornado). Garante grants de SELECT para anon.
ALTER VIEW public.marketplace_top_services SET (security_invoker = on);
ALTER VIEW public.marketplace_top_professionals SET (security_invoker = on);
ALTER VIEW public.marketplace_shop_stats SET (security_invoker = on);

GRANT SELECT ON public.marketplace_top_services TO anon, authenticated;
GRANT SELECT ON public.marketplace_top_professionals TO anon, authenticated;
GRANT SELECT ON public.marketplace_shop_stats TO anon, authenticated;