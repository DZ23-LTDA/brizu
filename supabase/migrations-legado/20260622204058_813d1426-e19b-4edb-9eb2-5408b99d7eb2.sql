ALTER VIEW public.marketplace_shops SET (security_invoker = true);
REVOKE SELECT (user_id) ON public.professionals FROM anon;