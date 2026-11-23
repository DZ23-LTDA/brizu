-- =====================================================================
-- P0 DO CATÁLOGO: a reivindicação de pré-cadastro NUNCA completava.
--
-- `validate_pre_registration_transition` só admite
--   INVITED -> LINK_OPENED | CLAIM_STARTED | ...   e   CLAIM_STARTED -> CLAIMED
-- mas `redeem_pre_registration_claim_scoped` gravava CLAIMED direto. Resultado,
-- reproduzido em transação revertida contra a produção:
--   ERROR: invalid_pre_registration_transition:INVITED->CLAIMED
-- Ou seja: com a propriedade VERIFICADA — o caminho feliz — o resgate abortava
-- sempre. Quem não tinha propriedade verificada recebia
-- 'ownership_verification_required' e nem chegava lá, o que escondia o defeito.
--
-- A variante ANTERIOR (redeem_pre_registration_claim) fazia certo:
--   UPDATE ... SET status='CLAIM_STARTED' WHERE id=... AND status IN ('INVITED','LINK_OPENED');
-- A variante escopada por vertical (migration 20260827000000) perdeu esse passo.
-- Aqui ele volta, imediatamente antes de gravar CLAIMED.
-- =====================================================================

CREATE OR REPLACE FUNCTION public.redeem_pre_registration_claim_scoped(_token_hash text, _user_id uuid, _vertical text)
 RETURNS TABLE(ok boolean, shop_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_inv public.pre_registration_claim_invites%ROWTYPE;
  v_pre public.pre_registered_businesses%ROWTYPE;
  v_shop_id uuid;
  v_business_type text;
BEGIN
  -- identidade nunca vem por parâmetro para um chamador autenticado
  IF auth.uid() IS NOT NULL AND _user_id IS DISTINCT FROM auth.uid() THEN
    RETURN QUERY SELECT false, NULL::uuid, 'forbidden_identity';
    RETURN;
  END IF;
  IF _vertical NOT IN ('BARBER', 'BEAUTY') THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_vertical';
    RETURN;
  END IF;

  SELECT invite.* INTO v_inv
  FROM public.pre_registration_claim_invites invite
  JOIN public.pre_registered_businesses preregistration
    ON preregistration.id = invite.pre_registration_id
  WHERE invite.token_hash = _token_hash
    AND preregistration.vertical = _vertical
  FOR UPDATE OF invite;

  IF v_inv.id IS NULL THEN RETURN QUERY SELECT false, NULL::uuid, 'invite_not_found'; RETURN; END IF;
  IF v_inv.status <> 'ACTIVE' THEN RETURN QUERY SELECT false, NULL::uuid, 'invite_inactive'; RETURN; END IF;
  IF v_inv.expires_at <= now() THEN
    UPDATE public.pre_registration_claim_invites SET status = 'EXPIRED' WHERE id = v_inv.id;
    RETURN QUERY SELECT false, NULL::uuid, 'invite_expired'; RETURN;
  END IF;

  SELECT * INTO v_pre
  FROM public.pre_registered_businesses
  WHERE id = v_inv.pre_registration_id AND vertical = _vertical
  FOR UPDATE;

  IF v_pre.id IS NULL THEN RETURN QUERY SELECT false, NULL::uuid, 'pre_registration_not_found'; RETURN; END IF;
  IF v_pre.claimed_shop_id IS NOT NULL OR v_pre.status IN ('CLAIMED', 'ONBOARDING', 'ACTIVE', 'PUBLISHED') THEN
    RETURN QUERY SELECT false, v_pre.claimed_shop_id, 'already_claimed'; RETURN;
  END IF;
  IF v_pre.status IN ('INVALID', 'DUPLICATE', 'OPTED_OUT', 'SUSPENDED') THEN
    RETURN QUERY SELECT false, NULL::uuid, 'pre_registration_ineligible'; RETURN;
  END IF;
  IF v_pre.ownership_verified_at IS NULL THEN
    UPDATE public.pre_registered_businesses SET status = 'CLAIM_STARTED'
    WHERE id = v_pre.id AND vertical = _vertical;
    UPDATE public.pre_registration_claim_invites
    SET claim_started_at = coalesce(claim_started_at, now()) WHERE id = v_inv.id;
    RETURN QUERY SELECT false, NULL::uuid, 'ownership_verification_required'; RETURN;
  END IF;

  IF NOT public.reserve_pre_registration_slug(v_pre.id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slug_conflict'; RETURN;
  END IF;

  v_business_type := CASE _vertical WHEN 'BARBER' THEN 'barbearia' ELSE 'salao' END;

  INSERT INTO public.shops(
    owner_id, business_type, name, slug, phone, whatsapp, email, address, city, state, zip,
    description, latitude, longitude, plan, plan_status, trial_ends_at, marketplace_visible,
    source, import_id, source_platform, source_url, claim_status, claimed_at,
    needs_owner_review, payment_methods, amenities, bookings_enabled
  ) VALUES (
    _user_id, v_business_type, v_pre.name, v_pre.slug, v_pre.phone,
    v_pre.whatsapp_candidate, v_pre.email, v_pre.address, v_pre.city, v_pre.state, v_pre.zip,
    v_pre.description, v_pre.latitude, v_pre.longitude, 'free', 'active', now() + interval '14 days',
    false, 'pre_registration', v_pre.import_id, v_pre.source, v_pre.source_url, 'claimed', now(),
    true, ARRAY(SELECT jsonb_array_elements_text(v_pre.payment_methods)), v_pre.amenities, false
  ) RETURNING id INTO v_shop_id;

  INSERT INTO public.shop_members(shop_id, user_id, role)
  VALUES(v_shop_id, _user_id, 'owner')
  ON CONFLICT ON CONSTRAINT shop_members_shop_id_user_id_key DO NOTHING;

  INSERT INTO public.services(shop_id, name, category, price, duration_minutes, active, public_visible)
  SELECT v_shop_id,
    left(trim(service.item->>'nome'), 120),
    nullif(left(trim(coalesce(service.item->>'categoria', '')), 120), ''),
    greatest(0, coalesce((service.item->>'valor_centavos')::numeric / 100, 0)),
    CASE WHEN coalesce((service.item->>'duracao_min')::integer, 0) > 0
      THEN (service.item->>'duracao_min')::integer ELSE 30 END,
    true,
    false
  FROM jsonb_array_elements(v_pre.services) WITH ORDINALITY AS service(item, ord)
  WHERE nullif(trim(service.item->>'nome'), '') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(v_pre.services) WITH ORDINALITY previous(item, ord)
      WHERE previous.ord < service.ord
        AND lower(trim(previous.item->>'nome')) = lower(trim(service.item->>'nome'))
    );

  INSERT INTO public.professionals(shop_id, name, photo_url, active)
  SELECT v_shop_id,
    left(trim(professional.item->>'nome'), 120),
    nullif(professional.item->>'storage_path', ''),
    true
  FROM jsonb_array_elements(v_pre.professionals) WITH ORDINALITY AS professional(item, ord)
  WHERE nullif(trim(professional.item->>'nome'), '') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(v_pre.professionals) WITH ORDINALITY previous(item, ord)
      WHERE previous.ord < professional.ord
        AND lower(trim(previous.item->>'nome')) = lower(trim(professional.item->>'nome'))
    );

  -- Caminha a máquina de estados: INVITED|LINK_OPENED -> CLAIM_STARTED -> CLAIMED.
  -- Sem este passo o trigger validate_pre_registration_transition aborta o resgate.
  UPDATE public.pre_registered_businesses
     SET status = 'CLAIM_STARTED'
   WHERE id = v_pre.id AND vertical = _vertical
     AND status IN ('INVITED','LINK_OPENED');

  UPDATE public.pre_registered_businesses
  SET status = 'CLAIMED', claimed_shop_id = v_shop_id, claimed_by = _user_id, claimed_at = now()
  WHERE id = v_pre.id AND vertical = _vertical;
  UPDATE public.pre_registration_claim_invites
  SET status = 'USED', used_at = now(), used_by = _user_id WHERE id = v_inv.id;
  UPDATE public.pre_registration_claim_requests
  SET status = 'COMPLETED', reviewed_at = coalesce(reviewed_at, now())
  WHERE pre_registration_id = v_pre.id AND requester_id = _user_id
    AND status IN ('PENDING', 'IN_REVIEW', 'VERIFIED');
  INSERT INTO public.pre_registration_events(pre_registration_id, event_type, actor_id, metadata)
  VALUES(
    v_pre.id,
    'CLAIM_COMPLETED',
    _user_id,
    jsonb_build_object('shop_id', v_shop_id, 'slug', v_pre.slug, 'vertical', _vertical)
  );

  RETURN QUERY SELECT true, v_shop_id, NULL::text;
END
$function$;

-- Mantém a postura de acesso: service_role apenas (o único chamador usa supabaseAdmin),
-- e a guarda de identidade continua dentro da função.
REVOKE EXECUTE ON FUNCTION public.redeem_pre_registration_claim_scoped(text, uuid, text) FROM authenticated;
