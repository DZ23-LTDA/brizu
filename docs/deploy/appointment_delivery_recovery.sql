-- Manual operator recovery only. No provider call and no automatic retry.
-- Read the runbook before using this against any real scheduler.
-- Required session settings: dz23.delivery_shop, dz23.delivery_appointment,
-- dz23.delivery_kind, dz23.delivery_resolution, dz23.delivery_proof.
-- dz23.delivery_channel (opcional): vazio = WhatsApp; 'push' ou 'email' = a reserva daquele canal do
-- lembrete de 24 h ou 2 h (chave com o canal no fim).
-- Resolution: confirmed_sent OR confirmed_not_dispatched (independent evidence).
-- One DO statement keeps marker + claim resolution atomic.
DO $recovery$
DECLARE
  v_shop uuid := nullif(current_setting('dz23.delivery_shop', true), '')::uuid;
  v_appointment uuid := nullif(current_setting('dz23.delivery_appointment', true), '')::uuid;
  v_kind text := current_setting('dz23.delivery_kind', true);
  v_resolution text := current_setting('dz23.delivery_resolution', true);
  v_proof text := current_setting('dz23.delivery_proof', true);
  v_channel text := coalesce(current_setting('dz23.delivery_channel', true), '');
  v_key text;
  v_field text;
  v_state text;
  v_marker timestamptz;
  v_claimed_at timestamptz;
BEGIN
  IF v_shop IS NULL OR v_appointment IS NULL OR v_kind IS NULL OR v_resolution IS NULL OR v_proof IS NULL
    OR v_kind NOT IN ('review', 'confirmation', 'reminder_24h', 'reminder_2h')
    OR v_channel NOT IN ('', 'push', 'email')
    OR (v_channel <> '' AND v_kind NOT IN ('reminder_24h', 'reminder_2h'))
    OR v_resolution NOT IN ('confirmed_sent', 'confirmed_not_dispatched')
    OR length(v_proof) NOT BETWEEN 1 AND 160 OR v_proof !~ '^[A-Za-z0-9._:/-]+$' THEN
    RAISE EXCEPTION 'appointment_delivery_recovery_parameters_invalid';
  END IF;
  v_field := CASE v_kind WHEN 'review' THEN 'review_request_sent_at' WHEN 'confirmation' THEN 'confirmation_sent_at'
    WHEN 'reminder_24h' THEN 'reminder_24h_sent_at' ELSE 'reminder_2h_sent_at' END;
  v_key := 'barber-appointment-delivery:v1:' || v_shop || ':' || v_appointment || ':' || v_kind
    || CASE WHEN v_channel <> '' THEN ':' || v_channel ELSE '' END;
  SELECT response_body->>'state', created_at INTO v_state, v_claimed_at FROM public.idempotency_keys
    WHERE key = v_key AND scope = 'barber_appointment_delivery_v1' FOR UPDATE;
  IF NOT FOUND OR v_state IS NULL OR v_state NOT IN ('processing', 'delivery_uncertain', 'provider_acknowledged') THEN
    RAISE EXCEPTION 'appointment_delivery_recovery_claim_not_pending';
  END IF;
  -- A send in flight holds no lock on this row: never touch a claim that may
  -- still be sending. Under the same FOR UPDATE, so the age check is atomic.
  IF v_state = 'processing' AND v_claimed_at > now() - interval '30 minutes' THEN
    RAISE EXCEPTION 'appointment_delivery_recovery_claim_recent';
  END IF;
  EXECUTE format('SELECT %I FROM public.appointments WHERE id = $1 AND shop_id = $2 FOR UPDATE', v_field)
    INTO v_marker USING v_appointment, v_shop;
  -- EXECUTE does not set FOUND. Verify scoped existence separately.
  IF NOT EXISTS (SELECT 1 FROM public.appointments WHERE id = v_appointment AND shop_id = v_shop) THEN
    RAISE EXCEPTION 'appointment_delivery_recovery_appointment_not_found';
  END IF;
  IF v_resolution = 'confirmed_sent' THEN
    EXECUTE format('UPDATE public.appointments SET %I = coalesce(%I, now()) WHERE id = $1 AND shop_id = $2', v_field, v_field)
      USING v_appointment, v_shop;
    UPDATE public.idempotency_keys SET response_status = 200,
      response_body = jsonb_build_object('state', 'sent', 'kind', v_kind, 'resolution', v_resolution, 'proof_ref', v_proof, 'resolved_at', now())
      WHERE key = v_key AND scope = 'barber_appointment_delivery_v1';
  ELSE
    IF v_marker IS NOT NULL OR v_state = 'provider_acknowledged' THEN
      RAISE EXCEPTION 'appointment_delivery_recovery_cannot_release_acknowledged';
    END IF;
    -- Retain a sanitized, immutable-by-this-procedure resolution receipt.
    -- The next authorized scheduler run may create a fresh claim and dispatch.
    INSERT INTO public.idempotency_keys(key, scope, expires_at, response_status, response_body)
      VALUES (v_key || ':resolution:' || gen_random_uuid(), 'barber_appointment_delivery_recovery_v1', 'infinity', 200,
        jsonb_build_object('state', 'released', 'kind', v_kind, 'prior_state', v_state,
          'resolution', v_resolution, 'proof_ref', v_proof, 'resolved_at', now()));
    DELETE FROM public.idempotency_keys WHERE key = v_key AND scope = 'barber_appointment_delivery_v1';
  END IF;
END;
$recovery$;
