ALTER VIEW public.marketplace_shops SET (security_invoker = false);
GRANT SELECT ON public.marketplace_shops TO anon;
GRANT SELECT ON public.marketplace_shops TO authenticated;
GRANT SELECT ON public.marketplace_shops TO service_role;