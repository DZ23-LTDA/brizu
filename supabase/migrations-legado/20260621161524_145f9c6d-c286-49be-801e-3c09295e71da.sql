
-- Remove redundant service_role ALL policies (service_role bypasses RLS anyway)
DROP POLICY IF EXISTS "Service role manages asaas subs" ON public.asaas_subscriptions;
DROP POLICY IF EXISTS "Service role manages plans" ON public.stripe_subscriptions;

-- Tighten public INSERT policies with sanity validation (no more WITH CHECK true)
DROP POLICY IF EXISTS "Anyone can request demo" ON public.demo_requests;
CREATE POLICY "Anyone can request demo"
  ON public.demo_requests FOR INSERT TO anon
  WITH CHECK (
    length(btrim(name)) BETWEEN 2 AND 120
    AND length(btrim(phone)) BETWEEN 8 AND 30
    AND (email IS NULL OR email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')
    AND status = 'new'
  );

DROP POLICY IF EXISTS "Auth can request demo" ON public.demo_requests;
CREATE POLICY "Auth can request demo"
  ON public.demo_requests FOR INSERT TO authenticated
  WITH CHECK (
    length(btrim(name)) BETWEEN 2 AND 120
    AND length(btrim(phone)) BETWEEN 8 AND 30
    AND (email IS NULL OR email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')
    AND status = 'new'
  );

DROP POLICY IF EXISTS "Anyone can subscribe" ON public.newsletter_subscribers;
CREATE POLICY "Anyone can subscribe"
  ON public.newsletter_subscribers FOR INSERT TO anon
  WITH CHECK (
    email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    AND confirmed = false
    AND unsubscribed_at IS NULL
  );

DROP POLICY IF EXISTS "Auth can subscribe" ON public.newsletter_subscribers;
CREATE POLICY "Auth can subscribe"
  ON public.newsletter_subscribers FOR INSERT TO authenticated
  WITH CHECK (
    email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    AND confirmed = false
    AND unsubscribed_at IS NULL
  );
