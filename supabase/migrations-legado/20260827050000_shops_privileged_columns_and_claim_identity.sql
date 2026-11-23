-- P1-a (bypass de cobrança + fuga de vertical): `authenticated` tem UPDATE em TODAS as
-- colunas de public.shops e a policy de dono é `is_shop_owner(id, uid())`. Provado em
-- transação revertida: o dono setou plan='enterprise', plan_status='active',
-- trial_ends_at=+10 anos, marketplace_premium=true, rating=5 e business_type='barbearia'
-- (esta última move um SALÃO para a vertical BARBER, furando o isolamento).
-- owner_id também era editável pelo próprio dono (transferência/sequestro do tenant).
--
-- Correção por TRIGGER (e não por REVOKE de coluna) porque os fluxos legítimos de
-- plataforma (billing-override.functions.ts, platform-shops.functions.ts) alteram
-- plan/plan_status com o cliente do PRÓPRIO usuário — porém sempre atrás de
-- assertSuperAdmin. A trigger libera: service_role, sessão direta no banco e super_admin.
--
-- business_type: o onboarding do Beleza ainda corrige 'barbearia'->'salao' pelo cliente
-- logo após criar a loja (o DEFAULT do banco é 'barbearia'). Por isso a troca continua
-- permitida ENQUANTO onboarding_completed_at IS NULL, e passa a ser bloqueada depois.
--
-- P1-b (identidade fornecida pelo chamador): redeem_pre_registration_claim_scoped é
-- SECURITY DEFINER, estava com EXECUTE para `authenticated` e recebe _user_id por
-- parâmetro sem nunca comparar com auth.uid() — quem tivesse um token de convite podia
-- resgatá-lo em nome de outra conta. A variante anterior sempre foi service_role-only.
-- Reversível: DROP TRIGGER trg_shops_privileged_columns; GRANT EXECUTE ... TO authenticated.

CREATE OR REPLACE FUNCTION public.guard_shop_privileged_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- servidor, sessão direta e super_admin seguem livres
  IF coalesce(auth.role(), '') = 'service_role'
     OR session_user IN ('supabase_admin', 'postgres')
     OR (auth.uid() IS NOT NULL AND public.has_role(auth.uid(), 'super_admin')) THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.owner_id IS DISTINCT FROM OLD.owner_id
     OR NEW.plan IS DISTINCT FROM OLD.plan
     OR NEW.plan_status IS DISTINCT FROM OLD.plan_status
     OR NEW.plan_cycle IS DISTINCT FROM OLD.plan_cycle
     OR NEW.plan_expires_at IS DISTINCT FROM OLD.plan_expires_at
     OR NEW.trial_ends_at IS DISTINCT FROM OLD.trial_ends_at
     OR NEW.marketplace_premium IS DISTINCT FROM OLD.marketplace_premium
     OR NEW.marketplace_premium_until IS DISTINCT FROM OLD.marketplace_premium_until
     OR NEW.rating IS DISTINCT FROM OLD.rating
     OR NEW.claim_status IS DISTINCT FROM OLD.claim_status
     OR NEW.claimed_at IS DISTINCT FROM OLD.claimed_at
     OR NEW.import_id IS DISTINCT FROM OLD.import_id
     OR NEW.source IS DISTINCT FROM OLD.source
     OR NEW.source_url IS DISTINCT FROM OLD.source_url
     OR NEW.source_platform IS DISTINCT FROM OLD.source_platform
     OR NEW.mp_preapproval_id IS DISTINCT FROM OLD.mp_preapproval_id
  THEN
    RAISE EXCEPTION 'forbidden: coluna privilegiada de shops só pode ser alterada pelo servidor'
      USING ERRCODE = '42501';
  END IF;

  -- vertical: livre durante o onboarding, travada depois que a loja está em operação
  IF NEW.business_type IS DISTINCT FROM OLD.business_type
     AND OLD.onboarding_completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'forbidden: a vertical da loja não pode ser trocada após o onboarding'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END
$function$;

ALTER FUNCTION public.guard_shop_privileged_columns() OWNER TO supabase_admin;
REVOKE ALL ON FUNCTION public.guard_shop_privileged_columns() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_shops_privileged_columns ON public.shops;
CREATE TRIGGER trg_shops_privileged_columns
BEFORE UPDATE ON public.shops
FOR EACH ROW
EXECUTE FUNCTION public.guard_shop_privileged_columns();

REVOKE EXECUTE ON FUNCTION public.redeem_pre_registration_claim_scoped(text, uuid, text) FROM authenticated;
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
$function$


;
