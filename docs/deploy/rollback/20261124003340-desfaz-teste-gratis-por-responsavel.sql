-- Desfaz a 20261124003340. REABRE a falha: cada estabelecimento novo volta a ganhar 7 dias, sem limite por pessoa.
-- APAGA quem já usou o teste (tabela e segredo): aplicar de novo só recupera os donos que ainda têm estabelecimento.
-- Não devolve nem tira período de ninguém: quem ficou sem teste ou com 3 dias continua assim; conceda pela plataforma.
-- O app desta versão chama as funções apagadas aqui: volte o app antes.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname = 'brizu-retencao-teste-gratis';
  END IF;
END $$;

DROP TRIGGER zz_teste_gratis_documento ON public.shops;
DROP TRIGGER zz_teste_gratis_reivindicado ON public.shops;
DROP TRIGGER zz_teste_gratis_registrado ON public.shops;
DROP TRIGGER zz_teste_gratis_ao_criar ON public.shops;

DROP FUNCTION public.brizu_registro_do_teste_gratis(uuid);
DROP FUNCTION public.brizu_casos_do_teste_gratis();
DROP FUNCTION public.brizu_situacao_do_teste_gratis(uuid);
DROP FUNCTION public.brizu_ja_usei_o_teste_gratis();
DROP FUNCTION private.brizu_apagar_testes_gratis_antigos();
DROP FUNCTION private.brizu_teste_gratis_ao_reivindicar();
DROP FUNCTION private.brizu_documento_no_teste_gratis();
DROP FUNCTION private.brizu_registrar_teste_gratis();
DROP FUNCTION private.brizu_documento_de_outro_teste(uuid, text);
DROP FUNCTION private.brizu_teste_gratis_ao_criar();
DROP FUNCTION private.brizu_ja_usou_o_teste(uuid);
DROP FUNCTION private.brizu_resumos_do_responsavel(uuid);
DROP FUNCTION private.brizu_documento_do_responsavel(text);
DROP FUNCTION private.brizu_caixa_do_email(text);
DROP FUNCTION private.brizu_resumo_do_teste(text, text);
DROP TABLE private.brizu_casos_do_teste_gratis;
DROP TABLE private.brizu_testes_gratis;
DELETE FROM vault.secrets WHERE name = 'BRIZU_TESTE_GRATIS_SEGREDO';

-- Licenças e Planos volta a mostrar o plano gravado (20261124003335)
CREATE OR REPLACE FUNCTION public.brizu_uso_das_licencas(_desde timestamptz)
  RETURNS TABLE(id uuid, name text, plan text, plan_status text, suspensa_em timestamptz,
                profissionais_ativos integer, profissionais_limite integer, agendamentos integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
  SELECT s.id, s.name, s.plan, s.plan_status, s.suspensa_em,
         (SELECT count(*)::integer FROM public.professionals p WHERE p.shop_id = s.id AND p.active),
         private.brizu_teto_de_profissionais(s.id),
         (SELECT count(*)::integer FROM public.appointments a WHERE a.shop_id = s.id AND a.created_at >= _desde)
    FROM public.shops s
   ORDER BY s.created_at DESC, s.id
$$;

-- as duas reivindicações como na 20261124001360: a equipe do pré-cadastro entra ativa
CREATE OR REPLACE FUNCTION public.redeem_pre_registration_claim(_token_hash text, _user_id uuid) RETURNS TABLE(ok boolean, shop_id uuid, error text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_inv public.pre_registration_claim_invites%ROWTYPE;
  v_pre public.pre_registered_businesses%ROWTYPE;
  v_shop_id uuid;
BEGIN
  SELECT * INTO v_inv FROM public.pre_registration_claim_invites
   WHERE token_hash=_token_hash FOR UPDATE;
  IF v_inv.id IS NULL THEN RETURN QUERY SELECT false,NULL::uuid,'invite_not_found'; RETURN; END IF;
  IF v_inv.status <> 'ACTIVE' THEN RETURN QUERY SELECT false,NULL::uuid,'invite_inactive'; RETURN; END IF;
  IF v_inv.expires_at <= now() THEN
    UPDATE public.pre_registration_claim_invites SET status='EXPIRED' WHERE id=v_inv.id;
    RETURN QUERY SELECT false,NULL::uuid,'invite_expired'; RETURN;
  END IF;

  SELECT * INTO v_pre FROM public.pre_registered_businesses
   WHERE id=v_inv.pre_registration_id FOR UPDATE;
  IF v_pre.id IS NULL THEN RETURN QUERY SELECT false,NULL::uuid,'pre_registration_not_found'; RETURN; END IF;
  IF v_pre.claimed_shop_id IS NOT NULL OR v_pre.status IN ('CLAIMED','ONBOARDING','ACTIVE','PUBLISHED') THEN
    RETURN QUERY SELECT false,v_pre.claimed_shop_id,'already_claimed'; RETURN;
  END IF;
  IF v_pre.status IN ('INVALID','DUPLICATE','OPTED_OUT','SUSPENDED') THEN
    RETURN QUERY SELECT false,NULL::uuid,'pre_registration_ineligible'; RETURN;
  END IF;
  IF v_pre.ownership_verified_at IS NULL THEN
    UPDATE public.pre_registered_businesses SET status='CLAIM_STARTED' WHERE id=v_pre.id;
    UPDATE public.pre_registration_claim_invites
       SET claim_started_at=coalesce(claim_started_at,now()) WHERE id=v_inv.id;
    RETURN QUERY SELECT false,NULL::uuid,'ownership_verification_required'; RETURN;
  END IF;

  UPDATE public.pre_registered_businesses SET status='CLAIM_STARTED'
   WHERE id=v_pre.id AND status IN ('INVITED','LINK_OPENED');

  IF NOT public.reserve_pre_registration_slug(v_pre.id) THEN
    RETURN QUERY SELECT false,NULL::uuid,'slug_conflict'; RETURN;
  END IF;

  INSERT INTO public.shops(
    owner_id,name,slug,phone,whatsapp,email,address,city,state,zip,description,
    latitude,longitude,plan,plan_status,trial_ends_at,marketplace_visible,
    source,import_id,source_platform,source_url,claim_status,claimed_at,
    needs_owner_review,payment_methods,amenities,bookings_enabled
  ) VALUES (
    _user_id,v_pre.name,v_pre.slug,v_pre.phone,v_pre.whatsapp_candidate,v_pre.email,
    v_pre.address,v_pre.city,v_pre.state,v_pre.zip,v_pre.description,
    v_pre.latitude,v_pre.longitude,'free','active',now()+interval '7 days',false,
    'pre_registration',v_pre.import_id,v_pre.source,v_pre.source_url,'claimed',now(),
    true,
    ARRAY(SELECT jsonb_array_elements_text(v_pre.payment_methods)),
    v_pre.amenities,false
  ) RETURNING id INTO v_shop_id;

  INSERT INTO public.shop_members(shop_id,user_id,role)
  VALUES(v_shop_id,_user_id,'owner')
  ON CONFLICT ON CONSTRAINT shop_members_shop_id_user_id_key DO NOTHING;

  INSERT INTO public.services(shop_id,name,category,price,duration_minutes,active,public_visible)
  SELECT v_shop_id,
    left(trim(s.item->>'nome'),120),
    nullif(left(trim(coalesce(s.item->>'categoria','')),120),''),
    greatest(0,coalesce((s.item->>'valor_centavos')::numeric/100,0)),
    CASE WHEN coalesce((s.item->>'duracao_min')::integer,0)>0
         THEN (s.item->>'duracao_min')::integer ELSE 30 END,
    true,false
  FROM jsonb_array_elements(v_pre.services) WITH ORDINALITY AS s(item,ord)
  WHERE nullif(trim(s.item->>'nome'),'') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_pre.services) WITH ORDINALITY p(item,ord)
      WHERE p.ord<s.ord AND lower(trim(p.item->>'nome'))=lower(trim(s.item->>'nome'))
    );

  INSERT INTO public.professionals(shop_id,name,photo_url,active)
  SELECT v_shop_id,left(trim(p.item->>'nome'),120),nullif(p.item->>'storage_path',''),true
  FROM jsonb_array_elements(v_pre.professionals) WITH ORDINALITY AS p(item,ord)
  WHERE nullif(trim(p.item->>'nome'),'') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_pre.professionals) WITH ORDINALITY q(item,ord)
      WHERE q.ord<p.ord AND lower(trim(q.item->>'nome'))=lower(trim(p.item->>'nome'))
    );

  UPDATE public.pre_registered_businesses
     SET status='CLAIMED',claimed_shop_id=v_shop_id,claimed_by=_user_id,claimed_at=now()
   WHERE id=v_pre.id;
  UPDATE public.pre_registration_claim_invites
     SET status='USED',used_at=now(),used_by=_user_id WHERE id=v_inv.id;
  UPDATE public.pre_registration_claim_requests
     SET status='COMPLETED',reviewed_at=coalesce(reviewed_at,now())
   WHERE pre_registration_id=v_pre.id AND requester_id=_user_id
     AND status IN ('PENDING','IN_REVIEW','VERIFIED');
  INSERT INTO public.pre_registration_events(pre_registration_id,event_type,actor_id,metadata)
  VALUES(v_pre.id,'CLAIM_COMPLETED',_user_id,
    jsonb_build_object('shop_id',v_shop_id,'slug',v_pre.slug));

  RETURN QUERY SELECT true,v_shop_id,NULL::text;
END;
$$;

CREATE OR REPLACE FUNCTION public.redeem_pre_registration_claim_scoped(_token_hash text, _user_id uuid, _vertical text) RETURNS TABLE(ok boolean, shop_id uuid, error text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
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

  -- Brizu: um motor só (constraint shops_motor_brizu, migração 20261124000400).
  -- Antes, BEAUTY gravava 'salao' e a reivindicação falhava na constraint. O
  -- pré-cadastro não traz ramos; o dono escolhe no assistente /configurar.
  v_business_type := 'barbearia';

  INSERT INTO public.shops(
    owner_id, business_type, name, slug, phone, whatsapp, email, address, city, state, zip,
    description, latitude, longitude, plan, plan_status, trial_ends_at, marketplace_visible,
    source, import_id, source_platform, source_url, claim_status, claimed_at,
    needs_owner_review, payment_methods, amenities, bookings_enabled
  ) VALUES (
    _user_id, v_business_type, v_pre.name, v_pre.slug, v_pre.phone,
    v_pre.whatsapp_candidate, v_pre.email, v_pre.address, v_pre.city, v_pre.state, v_pre.zip,
    v_pre.description, v_pre.latitude, v_pre.longitude, 'free', 'active', now() + interval '7 days',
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
$$;

COMMIT;
