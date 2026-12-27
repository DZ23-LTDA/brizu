-- Desfaz a 20261124003451 (ramo sem chute). Volte o app ANTES: o novo manda _ramos aos resgates.
-- Volta o DEFAULT {barbearia}, a busca que chuta e as rotinas como estavam, inclusive as duas sem chamador. O ramo que
-- cada dona escolheu fica; só se perde quem ainda não o tinha confirmado.
BEGIN;

SET LOCAL lock_timeout = '10s';

ALTER TABLE public.shops ALTER COLUMN ramos SET DEFAULT ARRAY['barbearia']::text[];

DO $$
DECLARE
  v_atual text := pg_get_viewdef('dz23_public_projection.barber_catalog_profiles'::regclass);
  v_antes constant text := $t$ELSE '{}'::text[]$t$;
BEGIN
  IF (length(v_atual) - length(replace(v_atual, v_antes, ''))) IS DISTINCT FROM length(v_antes) THEN
    RAISE EXCEPTION 'desfaz a 3451: a visão barber_catalog_profiles mudou; confira onde ela preenche ramos';
  END IF;
  EXECUTE 'CREATE OR REPLACE VIEW dz23_public_projection.barber_catalog_profiles WITH (security_barrier=''true'') AS '
    || replace(v_atual, v_antes, $t$ELSE ARRAY['barbearia'::text]$t$);
END $$;

DROP FUNCTION public.redeem_shop_claim_invite(text, uuid, text[]);
CREATE OR REPLACE FUNCTION public.redeem_shop_claim_invite(_token_hash text, _user_id uuid)
RETURNS TABLE(ok boolean, shop_id uuid, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_loja uuid;
  v_situacao text;
  v_inv public.shop_claim_invites%ROWTYPE;
BEGIN
  SELECT i.shop_id INTO v_loja FROM public.shop_claim_invites AS i WHERE i.token_hash = _token_hash;
  IF v_loja IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invite_not_found'; RETURN;
  END IF;

  -- a loja e depois o convite: de dois resgates da mesma loja ao mesmo tempo, só o primeiro vale
  -- já entregue e devolvida ao catálogo pela revogação antiga: a dona dela continua sendo a dona
  SELECT CASE WHEN s.claimed_at IS NOT NULL AND s.claim_status IN ('imported', 'invited') THEN 'claimed' ELSE s.claim_status END
    INTO v_situacao FROM public.shops AS s WHERE s.id = v_loja FOR UPDATE;
  SELECT i.* INTO v_inv FROM public.shop_claim_invites AS i WHERE i.token_hash = _token_hash FOR UPDATE;

  IF v_situacao = 'claimed' THEN
    RETURN QUERY SELECT false, NULL::uuid, 'already_claimed'; RETURN;
  END IF;
  IF v_inv.id IS NULL OR v_inv.status <> 'active'
     OR v_situacao IS NULL OR v_situacao NOT IN ('imported', 'invited') THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invite_inactive'; RETURN;
  END IF;
  IF v_inv.expires_at < now() THEN
    UPDATE public.shop_claim_invites SET status = 'expired' WHERE id = v_inv.id;
    RETURN QUERY SELECT false, NULL::uuid, 'invite_expired'; RETURN;
  END IF;

  -- quem resgata provou o e-mail da conta: o convite não é gasto antes disso
  IF NOT EXISTS (
    SELECT 1
      FROM auth.users AS conta
     WHERE conta.id = _user_id
       AND conta.deleted_at IS NULL
       AND (conta.banned_until IS NULL OR conta.banned_until <= statement_timestamp())
       AND nullif(btrim(conta.email), '') IS NOT NULL
       AND conta.email !~* '@dz23\.local$'
       AND conta.email_confirmed_at IS NOT NULL
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'email_not_confirmed'; RETURN;
  END IF;

  UPDATE public.shops
     SET owner_id    = _user_id,
         claim_status = 'claimed',
         claimed_at   = now(),
         updated_at   = now()
   WHERE id = v_loja;

  INSERT INTO public.shop_members(shop_id, user_id, role)
    VALUES (v_loja, _user_id, 'owner')
    ON CONFLICT DO NOTHING;

  UPDATE public.shop_claim_invites AS i
     SET status  = CASE WHEN i.id = v_inv.id THEN 'used' ELSE 'revoked' END,
         used_at = CASE WHEN i.id = v_inv.id THEN now() END,
         used_by = CASE WHEN i.id = v_inv.id THEN _user_id END
   WHERE i.shop_id = v_loja AND i.status = 'active';

  RETURN QUERY SELECT true, v_loja, NULL::text;
END;
$$;

DROP FUNCTION public.redeem_pre_registration_claim(text, uuid, text[]);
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
  SELECT v_shop_id,left(trim(p.item->>'nome'),120),nullif(p.item->>'storage_path',''),
    private.brizu_teto_de_profissionais(v_shop_id) IS NULL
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
    private.brizu_teto_de_profissionais(v_shop_id) IS NULL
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

CREATE OR REPLACE FUNCTION public.brizu_plataforma_concluir_loja(
  _chave uuid,
  _ator uuid,
  _dono uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_reg record;
  d jsonb;
  v_base text;
  v_slug text;
  v_shop uuid;
  v_tentativa integer;
  v_trial integer;
  v_flag text;
  v_restricao text;
BEGIN
  IF _ator IS NULL OR NOT coalesce(public.is_super_admin(_ator), false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('plataforma-cria-loja:' || _chave::text, 0));
  SELECT * INTO v_reg FROM public.platform_shop_creations WHERE chave = _chave FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'creation_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_reg.criado_por IS DISTINCT FROM _ator THEN
    RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
  END IF;
  -- já concluída: a mesma loja, sem duplicar
  IF v_reg.status = 'CONCLUIDA' THEN
    RETURN jsonb_build_object('ok', true, 'shop_id', v_reg.shop_id, 'slug', v_reg.slug,
      'owner_id', v_reg.owner_id, 'repetida', true);
  END IF;
  -- o dono tem de ser a conta viva do e-mail da intenção, com prova de posse
  -- (e-mail confirmado ou conta criada por convite), como no início
  IF _dono IS NULL OR NOT EXISTS (
    SELECT 1 FROM auth.users AS u
     WHERE u.id = _dono AND u.deleted_at IS NULL AND lower(u.email) = v_reg.owner_email
       AND (u.email_confirmed_at IS NOT NULL
            OR (u.invited_at IS NOT NULL AND coalesce(u.encrypted_password, '') = ''))
  ) THEN
    RAISE EXCEPTION 'dono_invalido' USING ERRCODE = '22023';
  END IF;

  d := v_reg.dados;
  v_trial := coalesce((d ->> 'trial_days')::integer, 0);
  IF v_trial < 0 OR v_trial > 90 THEN
    RAISE EXCEPTION 'dados_invalidos' USING ERRCODE = '22023';
  END IF;

  -- perfil: cria; o nome e o telefone de quem já tem perfil não são trocados
  INSERT INTO public.profiles (id, full_name, phone)
  VALUES (_dono, nullif(btrim(d ->> 'owner_name'), ''), nullif(btrim(d ->> 'owner_phone'), ''))
  ON CONFLICT (id) DO UPDATE
     SET full_name = coalesce(nullif(btrim(profiles.full_name), ''), EXCLUDED.full_name),
         phone = coalesce(nullif(btrim(profiles.phone), ''), EXCLUDED.phone);

  INSERT INTO public.user_roles (user_id, role) VALUES (_dono, 'owner'::public.app_role)
  ON CONFLICT DO NOTHING;

  -- slug único sob a unicidade do banco (shops_vertical_slug_key)
  -- base com folga para o sufixo (-50)
  v_base := nullif(rtrim(left(regexp_replace(lower(coalesce(d ->> 'slug_base', '')), '[^a-z0-9-]+', '', 'g'), 46), '-'), '');
  IF v_base IS NULL THEN
    v_base := 'loja-' || left(replace(_chave::text, '-', ''), 8);
  END IF;
  FOR v_tentativa IN 0..50 LOOP
    v_slug := CASE WHEN v_tentativa = 0 THEN v_base ELSE v_base || '-' || v_tentativa END;
    BEGIN
    INSERT INTO public.shops (
      owner_id, name, slug, cnpj, city, state, zip, address, email, phone,
      plan, plan_cycle, plan_status, trial_ends_at, marketplace_visible
    ) VALUES (
      _dono,
      btrim(d ->> 'name'),
      v_slug,
      nullif(d ->> 'cnpj', ''),
      nullif(d ->> 'city', ''),
      nullif(d ->> 'state', ''),
      nullif(d ->> 'zip', ''),
      nullif(d ->> 'address', ''),
      v_reg.owner_email,
      nullif(d ->> 'owner_phone', ''),
      d ->> 'plan',
      d ->> 'plan_cycle',
      CASE WHEN v_trial > 0 THEN 'trialing' ELSE 'active' END,
      CASE WHEN v_trial > 0 THEN now() + make_interval(days => v_trial) END,
      true
    )
    ON CONFLICT ((CASE WHEN business_type = 'barbearia' THEN 'BARBER' ELSE 'BEAUTY' END), slug)
      WHERE slug IS NOT NULL DO NOTHING
    RETURNING id INTO v_shop;
    EXCEPTION WHEN check_violation THEN
      -- slug reservado (admin, app, ...): tenta o próximo candidato; qualquer
      -- outra restrição sobe
      GET STACKED DIAGNOSTICS v_restricao = CONSTRAINT_NAME;
      IF v_restricao IS DISTINCT FROM 'shops_slug_nao_reservado' THEN
        RAISE;
      END IF;
      v_shop := NULL;
    END;
    EXIT WHEN v_shop IS NOT NULL;
  END LOOP;
  IF v_shop IS NULL THEN
    RAISE EXCEPTION 'slug_unavailable' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_shop, _dono, 'owner')
  ON CONFLICT (shop_id, user_id) DO NOTHING;
  INSERT INTO public.no_show_rules (shop_id) VALUES (v_shop);
  FOR v_flag IN SELECT DISTINCT f FROM jsonb_array_elements_text(coalesce(d -> 'flags', '[]'::jsonb)) AS t(f) LOOP
    INSERT INTO public.feature_flags (shop_id, flag_key, enabled) VALUES (v_shop, v_flag, true)
    ON CONFLICT (shop_id, flag_key) DO NOTHING;
  END LOOP;

  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('shop.create_wizard', _ator, _dono, v_shop,
    jsonb_build_object('plan', d ->> 'plan', 'cycle', d ->> 'plan_cycle', 'trial_days', v_trial,
      'flags', coalesce(d -> 'flags', '[]'::jsonb), 'chave', _chave));

  UPDATE public.platform_shop_creations
     SET status = 'CONCLUIDA', owner_id = _dono, shop_id = v_shop, slug = v_slug,
         concluida_em = now(), atualizado_em = now()
   WHERE chave = _chave;

  RETURN jsonb_build_object('ok', true, 'shop_id', v_shop, 'slug', v_slug, 'owner_id', _dono,
    'repetida', false);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.brizu_plataforma_iniciar_loja(
  _chave uuid,
  _ator uuid,
  _dados jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_hash text;
  v_email text;
  v_reg record;
  v_dono uuid;
  v_pendente boolean;
BEGIN
  IF _ator IS NULL OR NOT coalesce(public.is_super_admin(_ator), false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _chave IS NULL OR _dados IS NULL OR jsonb_typeof(_dados) <> 'object' THEN
    RAISE EXCEPTION 'dados_invalidos' USING ERRCODE = '22023';
  END IF;
  v_email := lower(btrim(_dados ->> 'owner_email'));
  IF v_email IS NULL OR v_email = '' OR position('@' IN v_email) = 0 THEN
    RAISE EXCEPTION 'dados_invalidos' USING ERRCODE = '22023';
  END IF;
  -- o texto do jsonb é canônico (chaves ordenadas): mesmo pedido, mesmo hash
  v_hash := encode(extensions.digest(_dados::text, 'sha256'), 'hex');

  PERFORM pg_advisory_xact_lock(hashtextextended('plataforma-cria-loja:' || _chave::text, 0));
  SELECT * INTO v_reg FROM public.platform_shop_creations WHERE chave = _chave FOR UPDATE;
  IF FOUND THEN
    IF v_reg.dados_hash IS DISTINCT FROM v_hash OR v_reg.criado_por IS DISTINCT FROM _ator THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
    END IF;
    IF v_reg.status = 'CONCLUIDA' THEN
      RETURN jsonb_build_object('ok', true, 'status', 'CONCLUIDA', 'shop_id', v_reg.shop_id,
        'slug', v_reg.slug, 'owner_id', v_reg.owner_id);
    END IF;
  ELSE
    INSERT INTO public.platform_shop_creations (chave, criado_por, dados, dados_hash, owner_email)
    VALUES (_chave, _ator, _dados, v_hash, v_email);
  END IF;

  -- o dono pelo e-mail: só conta viva com prova de posse do e-mail (e-mail
  -- confirmado, ou conta criada por CONVITE: quem aceita o convite é quem lê o
  -- e-mail e define a senha). Conta de cadastro NÃO confirmada com esse e-mail
  -- pode ser de outra pessoa (pré-cadastro para sequestrar a loja): não vira
  -- dono nem recebe convite (auditoria 002070, rodada 1)
  -- convidada SEM senha (rodada 2): invited_at é carimbado por quem envia o
  -- convite; uma conta de cadastro com senha própria que recebesse um convite
  -- não pode passar por convidada
  SELECT u.id, (u.email_confirmed_at IS NULL) INTO v_dono, v_pendente
    FROM auth.users AS u
   WHERE lower(u.email) = v_email AND u.deleted_at IS NULL
     AND (u.email_confirmed_at IS NOT NULL
          OR (u.invited_at IS NOT NULL AND coalesce(u.encrypted_password, '') = ''))
   ORDER BY u.created_at
   LIMIT 1;
  IF v_dono IS NULL AND EXISTS (
    SELECT 1 FROM auth.users AS u WHERE lower(u.email) = v_email AND u.deleted_at IS NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'status', 'PENDENTE', 'error', 'conta_nao_verificada');
  END IF;
  UPDATE public.platform_shop_creations
     SET owner_id = v_dono, atualizado_em = now()
   WHERE chave = _chave AND owner_id IS DISTINCT FROM v_dono;

  -- convite_pendente: a conta é convidada e ainda não aceitou; o servidor
  -- (re)envia o convite ANTES de concluir, e não conclui se o envio falhar
  -- (auditoria 002070, rodada 2)
  RETURN jsonb_build_object('ok', true, 'status', 'PENDENTE', 'owner_id', v_dono,
    'convite_pendente', coalesce(v_pendente, false));
END;
$fn$;

DROP FUNCTION private.create_shop_with_owner(text, text, text, text[]);
CREATE OR REPLACE FUNCTION private.create_shop_with_owner(_name text, _slug text, _phone text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $_$
DECLARE
  _uid uuid := auth.uid();
  _shop_id uuid;
  _candidate text;
  _attempt integer;
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  IF _name IS NULL OR length(btrim(_name)) < 2 THEN
    RAISE EXCEPTION 'invalid name' USING ERRCODE = '22023';
  END IF;
  IF _slug IS NULL OR length(_slug) NOT BETWEEN 3 AND 60
     OR _slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
  THEN
    RAISE EXCEPTION 'invalid slug' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('barber-create:' || _uid::text, 0)
  );

  FOR _attempt IN 0..4 LOOP
    _candidate := CASE
      WHEN _attempt = 0 THEN rtrim(left(_slug, 48), '-')
      ELSE rtrim(left(_slug, 35), '-') || '-' ||
        left(md5(_uid::text || ':' || _slug || ':' || _attempt::text), 12)
    END;

    SELECT shop.id
      INTO _shop_id
      FROM public.shops shop
     WHERE shop.owner_id = _uid
       AND shop.business_type = 'barbearia'
       AND shop.slug = _candidate
       AND shop.name = btrim(_name)
       AND shop.phone IS NOT DISTINCT FROM nullif(btrim(_phone), '');

    IF _shop_id IS NOT NULL THEN
      RETURN _shop_id;
    END IF;

    INSERT INTO public.shops (
      owner_id,
      name,
      slug,
      phone,
      business_type,
      marketplace_visible,
      bookings_enabled,
      business_hours
    ) VALUES (
      _uid,
      btrim(_name),
      _candidate,
      nullif(btrim(_phone), ''),
      'barbearia',
      false,
      false,
      '{}'::jsonb
    )
    ON CONFLICT (
      (CASE WHEN business_type = 'barbearia' THEN 'BARBER' ELSE 'BEAUTY' END),
      slug
    ) WHERE slug IS NOT NULL
    DO NOTHING
    RETURNING id INTO _shop_id;

    EXIT WHEN _shop_id IS NOT NULL;
  END LOOP;

  IF _shop_id IS NULL THEN
    RAISE EXCEPTION 'slug unavailable' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (_shop_id, _uid, 'owner');

  INSERT INTO public.no_show_rules (shop_id)
  VALUES (_shop_id);

  INSERT INTO public.user_roles (user_id, role)
  VALUES (_uid, 'owner'::public.app_role)
  ON CONFLICT DO NOTHING;

  INSERT INTO public.business_hours (
    shop_id,
    weekday,
    closed,
    opens_at,
    closes_at,
    break_start,
    break_end
  )
  SELECT _shop_id, weekday, true, NULL, NULL, NULL, NULL
  FROM generate_series(0, 6) AS weekday
  ON CONFLICT (shop_id, weekday) DO UPDATE SET
    closed = true,
    opens_at = NULL,
    closes_at = NULL,
    break_start = NULL,
    break_end = NULL;

  RETURN _shop_id;
END;
$_$;
COMMENT ON FUNCTION private.create_shop_with_owner(text, text, text) IS
  'Creates an idempotent Barber tenant privately with bookings disabled until explicit owner configuration.';

CREATE OR REPLACE FUNCTION public.create_shop_with_owner(_name text, _slug text, _phone text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  caller_id uuid := auth.uid();
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM auth.users AS identity
     WHERE identity.id = caller_id
       AND identity.deleted_at IS NULL
       AND (identity.banned_until IS NULL OR identity.banned_until <= statement_timestamp())
       AND (
         identity.email_confirmed_at IS NOT NULL
         OR identity.phone_confirmed_at IS NOT NULL
       )
  ) THEN
    RAISE EXCEPTION 'verified identity required' USING ERRCODE = '42501';
  END IF;

  RETURN private.create_shop_with_owner(_name, _slug, _phone);
END;
$$;
COMMENT ON FUNCTION public.create_shop_with_owner(text, text, text) IS
  'Creates a Barber tenant only for the caller current verified, non-banned Auth identity.';

CREATE OR REPLACE FUNCTION public.brizu_criar_empresa(
  _name text,
  _slug text,
  _ramos text[],
  _phone text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO 'pg_catalog'
  AS $$
DECLARE
  caller_id uuid := auth.uid();
  _shop_id uuid;
  _limpos text[];
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM auth.users AS identity
     WHERE identity.id = caller_id
       AND identity.deleted_at IS NULL
       AND (identity.banned_until IS NULL OR identity.banned_until <= statement_timestamp())
       AND (
         identity.email_confirmed_at IS NOT NULL
         OR identity.phone_confirmed_at IS NOT NULL
       )
  ) THEN
    RAISE EXCEPTION 'verified identity required' USING ERRCODE = '42501';
  END IF;

  -- tira repetidos mantendo a ordem (o primeiro é o principal)
  SELECT array_agg(r ORDER BY pos)
    INTO _limpos
    FROM (
      SELECT DISTINCT ON (r) r, pos
        FROM unnest(_ramos) WITH ORDINALITY AS t(r, pos)
       WHERE r IS NOT NULL
       ORDER BY r, pos
    ) AS unicos;

  IF _limpos IS NULL OR cardinality(_limpos) = 0 THEN
    RAISE EXCEPTION 'at least one ramo required' USING ERRCODE = '22023';
  END IF;

  _shop_id := private.create_shop_with_owner(_name, _slug, _phone);

  -- a constraint shops_ramos_validos recusa ramo fora da lista
  UPDATE public.shops SET ramos = _limpos WHERE id = _shop_id AND owner_id = caller_id;

  RETURN _shop_id;
END;
$$;

DROP TRIGGER shops_ramo_confirmado ON public.shops;
DROP FUNCTION private.brizu_ramo_confirmado();
ALTER TABLE public.shops DROP COLUMN ramos_a_confirmar;
DROP FUNCTION private.brizu_ramos_do_pedido(jsonb);
DROP FUNCTION private.brizu_ramos_escolhidos(text[]);

REVOKE ALL ON FUNCTION private.create_shop_with_owner(text, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_shop_with_owner(text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_shop_with_owner(text, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.redeem_pre_registration_claim(text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.redeem_pre_registration_claim(text, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.redeem_pre_registration_claim_scoped(text, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.redeem_pre_registration_claim_scoped(text, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.redeem_shop_claim_invite(text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.redeem_shop_claim_invite(text, uuid) TO service_role;

-- sem isto, o próximo push acha que a migração já está aplicada
DO $$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124003451';
  END IF;
END $$;
COMMIT;

NOTIFY pgrst, 'reload schema';
