DO $test$
DECLARE
  ready_shop record;
  no_link record;
  inactive_link record;
BEGIN
  SELECT * INTO ready_shop FROM public.shop_ready_for_bookings('00000000-0000-4000-8000-000000000001');
  SELECT * INTO no_link FROM public.shop_ready_for_bookings('00000000-0000-4000-8000-000000000002');
  SELECT * INTO inactive_link FROM public.shop_ready_for_bookings('00000000-0000-4000-8000-000000000003');

  IF ready_shop.ready IS DISTINCT FROM true OR cardinality(ready_shop.missing) <> 0 THEN
    RAISE EXCEPTION 'assigned active public service should be ready: %', ready_shop.missing;
  END IF;
  IF no_link.ready IS DISTINCT FROM false
     OR NOT ('no_bookable_service_professional' = ANY(no_link.missing)) THEN
    RAISE EXCEPTION 'unassigned service should fail readiness: %', no_link.missing;
  END IF;
  IF inactive_link.ready IS DISTINCT FROM false
     OR NOT ('no_bookable_service_professional' = ANY(inactive_link.missing)) THEN
    RAISE EXCEPTION 'inactive assigned service should fail readiness: %', inactive_link.missing;
  END IF;
  -- Brizu: o oráculo detalhado (diz o que falta na loja) é só do servidor, como na
  -- produção; o site usa o embrulho public.dz23_shop_ready_for_booking (sim/não).
  IF has_function_privilege('anon', 'public.shop_ready_for_bookings(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.shop_ready_for_bookings(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'readiness oracle must not be executable from the browser';
  END IF;
  IF has_function_privilege('service_role', 'public.shop_ready_for_bookings(uuid)', 'EXECUTE') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'service_role readiness privilege missing';
  END IF;
  RAISE NOTICE 'booking readiness assignment assertions passed';
END;
$test$;

-- A relation cannot combine a service from shop B and a professional from A.
BEGIN;
INSERT INTO public.professional_services VALUES
  ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000021');
SET LOCAL ROLE service_role;
DO $test$
DECLARE actual record;
BEGIN
  SELECT * INTO actual FROM public.shop_ready_for_bookings('00000000-0000-4000-8000-000000000002');
  IF actual.ready IS DISTINCT FROM false
     OR NOT ('no_bookable_service_professional' = ANY(actual.missing)) THEN
    RAISE EXCEPTION 'cross-shop assignment must not make shop ready';
  END IF;
  SELECT * INTO actual FROM public.shop_ready_for_bookings('00000000-0000-4000-8000-000000000001');
  IF actual.ready IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'anon must be able to inspect valid readiness';
  END IF;
END;
$test$;
ROLLBACK;
