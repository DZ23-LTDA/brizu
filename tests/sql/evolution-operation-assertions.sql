DO $$
DECLARE
  claimed jsonb;
  finalized jsonb;
  disconnect_claim jsonb;
  delete_during_disconnect jsonb;
  stale_probe jsonb;
  stale_apply jsonb;
  stored_secret text;
BEGIN
  IF to_regprocedure('extensions.gen_random_bytes(integer)') IS NULL THEN
    RAISE EXCEPTION 'pgcrypto function is not available in production-compatible schema';
  END IF;
  claimed := public.claim_evolution_instance_operation(
    '00000000-0000-4000-8000-000000000001',
    'present',
    'dz23_000000000000400080000000',
    '10000000-0000-4000-8000-000000000001',
    120
  );
  IF claimed ->> 'claimed' <> 'true' THEN
    RAISE EXCEPTION 'present lease was not claimed: %', claimed;
  END IF;

  finalized := public.finalize_evolution_instance_operation(
    '00000000-0000-4000-8000-000000000001',
    'present',
    'dz23_000000000000400080000000',
    '10000000-0000-4000-8000-000000000001',
    (claimed ->> 'generation')::bigint
  );
  IF finalized ->> 'completed' <> 'true' THEN
    RAISE EXCEPTION 'present lease was not finalized: %', finalized;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.shops
    WHERE id = '00000000-0000-4000-8000-000000000001'
      AND whatsapp_instance_name = 'dz23_000000000000400080000000'
      AND whatsapp_status = 'connecting'
  ) THEN
    RAISE EXCEPTION 'present finalize did not publish binding';
  END IF;

  stale_probe := public.capture_evolution_status_probe(
    '00000000-0000-4000-8000-000000000001'
  );
  IF stale_probe ->> 'captured' <> 'true'
     OR stale_probe ->> 'instance_name' <> 'dz23_000000000000400080000000' THEN
    RAISE EXCEPTION 'status probe snapshot invalid: %', stale_probe;
  END IF;

  disconnect_claim := public.claim_evolution_instance_operation(
    '00000000-0000-4000-8000-000000000001',
    'disconnecting',
    'dz23_000000000000400080000000',
    '10000000-0000-4000-8000-000000000002',
    120
  );
  IF disconnect_claim ->> 'claimed' <> 'true' THEN
    RAISE EXCEPTION 'disconnect lease was not claimed: %', disconnect_claim;
  END IF;

  delete_during_disconnect := public.claim_evolution_instance_operation(
    '00000000-0000-4000-8000-000000000001',
    'absent',
    'dz23_000000000000400080000000',
    '10000000-0000-4000-8000-000000000003',
    120
  );
  IF delete_during_disconnect ->> 'claimed' <> 'false'
     OR delete_during_disconnect ->> 'reason' <> 'disconnect_in_progress' THEN
    RAISE EXCEPTION 'DELETE crossed active disconnect: %', delete_during_disconnect;
  END IF;

  finalized := public.finalize_evolution_instance_operation(
    '00000000-0000-4000-8000-000000000001',
    'disconnecting',
    'dz23_000000000000400080000000',
    '10000000-0000-4000-8000-000000000002',
    (disconnect_claim ->> 'generation')::bigint
  );
  IF finalized ->> 'completed' <> 'true' OR finalized ->> 'desired_state' <> 'present' THEN
    RAISE EXCEPTION 'disconnect finalize did not restore present: %', finalized;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.shops
    WHERE id = '00000000-0000-4000-8000-000000000001'
      AND whatsapp_instance_name = 'dz23_000000000000400080000000'
      AND whatsapp_status = 'disconnected'
  ) THEN
    RAISE EXCEPTION 'disconnect finalize changed binding or missed status';
  END IF;

  stale_apply := public.apply_evolution_status_probe(
    '00000000-0000-4000-8000-000000000001',
    'dz23_000000000000400080000000',
    (stale_probe ->> 'generation')::bigint,
    'connected'
  );
  IF stale_apply ->> 'applied' <> 'false'
     OR stale_apply ->> 'reason' <> 'generation_changed' THEN
    RAISE EXCEPTION 'stale status probe crossed disconnect: %', stale_apply;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.shops
    WHERE id = '00000000-0000-4000-8000-000000000001'
      AND whatsapp_status = 'disconnected'
  ) THEN
    RAISE EXCEPTION 'stale status probe restored connected';
  END IF;

  stored_secret := public.get_or_create_evolution_webhook_secret(
    '00000000-0000-4000-8000-000000000001'
  );
  IF length(stored_secret) <> 48 THEN
    RAISE EXCEPTION 'invalid webhook secret length';
  END IF;
  IF stored_secret IS DISTINCT FROM (
    SELECT evolution_webhook_secret FROM public.shop_secrets
    WHERE shop_id = '00000000-0000-4000-8000-000000000001'
  ) THEN
    RAISE EXCEPTION 'RPC returned a value different from persisted secret';
  END IF;
END
$$;

DO $$
BEGIN
  BEGIN
    PERFORM public.get_or_create_evolution_webhook_secret(
      'ffffffff-ffff-4fff-8fff-ffffffffffff'
    );
    RAISE EXCEPTION 'missing shop unexpectedly received a secret';
  EXCEPTION
    WHEN no_data_found THEN NULL;
  END;
END
$$;

SELECT 'evolution_operation_contract_ok' AS result;
