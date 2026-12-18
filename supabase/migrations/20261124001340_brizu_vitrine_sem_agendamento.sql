-- Plano Vitrine: loja sem plano pago nem teste ativo NÃO recebe agendamento.
--
-- Decisão do dono (10-decisoes/2026-11-24-brizu-modelo-gratis-e-pago.md,
-- execução aprovada em 2026-11-25): perfil grátis para sempre ("Vitrine"), mas
-- agendamento online e agenda só no pago (ou no teste de 14 dias). Acabou o
-- teste ou o plano parou: a página continua no ar, o botão de agendar some.
--
-- Antes: o fim do teste era calculado só em dz23_plan_state (access RESTRICTED)
-- e barrava apenas quem escreve logado (RLS). As portas públicas (site, conector
-- do WhatsApp, Sofia) conferiam só plan_status = 'active' e seguiam agendando.
--
-- 1) private.brizu_plano_acesso: a conta do acesso (FULL/TRIAL/GRACE/RESTRICTED)
--    num lugar só, sem checar quem pergunta. dz23_plan_state passa a usá-la
--    (mesma regra, mesma checagem de quem pode ler).
-- 2) private.brizu_recurso_liberado: o recurso do plano (plan_entitlements),
--    pela mesma regra de dz23_has_entitlement, mas sem a exceção do service_role
--    (a Sofia e o servidor perguntam como service_role e precisam da resposta real).
-- 3) shop_ready_for_bookings ganha o motivo 'plan_no_online_booking' (recurso
--    link_agendamento). Daí em diante tudo que já usa a prontidão para: visões
--    do catálogo (botão "Agendar"), wizard, disponibilidade e criação pública.
-- 4) private.shop_is_bookable (reserva temporária de horário) também confere.
-- 5) Gatilho em appointments: nenhum agendamento novo em loja sem o recurso
--    'agenda' (Sofia, painel, book_appointment_safe…). Rotinas do próprio banco
--    (postgres/supabase_admin: migrações, cron, testes SQL) passam.

-- 0) A regra é "falha fechada" (sem linha = sem recurso). Antes de ligá-la,
--    confere que TODO plano pago e o teste têm os recursos usados aqui; se faltar
--    alguma linha, a migração para (melhor que bloquear loja pagante).
DO $$
DECLARE
  v_faltando text;
BEGIN
  SELECT string_agg(format('%s/%s/%s', v.vertical, t.tier, f.feature), ', ')
    INTO v_faltando
    FROM (VALUES ('BARBER'), ('BEAUTY')) v(vertical)
    CROSS JOIN (VALUES ('trial'), ('starter'), ('pro'), ('premium'), ('enterprise'),
                       ('growth'), ('business')) t(tier)
    CROSS JOIN (VALUES ('agenda'), ('link_agendamento'), ('whatsapp')) f(feature)
   WHERE NOT EXISTS (
     SELECT 1 FROM public.plan_entitlements e
      WHERE e.vertical = v.vertical AND e.tier = t.tier
        AND e.feature = f.feature AND e.included
   );
  IF v_faltando IS NOT NULL THEN
    RAISE EXCEPTION 'plan_entitlements incompleta para o plano Vitrine: %', v_faltando;
  END IF;
END $$;

-- 1) acesso da loja, sem checagem de quem pergunta (uso interno)
CREATE OR REPLACE FUNCTION private.brizu_plano_acesso(_shop_id uuid)
RETURNS TABLE(vertical text, tier text, status text, trial_ends_at timestamptz, in_trial boolean, access text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH s AS (
    SELECT sh.id, sh.business_type, sh.plan_status, sh.trial_ends_at, sh.plan_expires_at,
           public.dz23_vertical_for_business_type(sh.business_type) AS vertical
    FROM public.shops sh
    WHERE sh.id = _shop_id
  ),
  eff AS (
    SELECT effective.*
    FROM s
    CROSS JOIN LATERAL public.get_effective_plan(s.id) effective
    LIMIT 1
  ),
  cancel_override AS (
    SELECT true AS canceled
    FROM s
    JOIN public.subscription_overrides o ON o.shop_id = s.id
    WHERE o.active
      AND o.action = 'cancel'
      AND (o.expires_at IS NULL OR o.expires_at > now())
    LIMIT 1
  )
  SELECT
    s.vertical,
    lower(coalesce(eff.plan, 'free')) AS tier,
    CASE WHEN (SELECT canceled FROM cancel_override) THEN 'canceled'
         ELSE lower(coalesce(s.plan_status, 'active')) END AS status,
    s.trial_ends_at,
    (s.trial_ends_at IS NOT NULL AND s.trial_ends_at > now()) AS in_trial,
    CASE
      WHEN (SELECT canceled FROM cancel_override) THEN 'RESTRICTED'
      WHEN lower(coalesce(s.plan_status, 'active')) IN ('canceled', 'cancelled') THEN 'RESTRICTED'
      WHEN lower(coalesce(s.plan_status, 'active')) = 'past_due'
        THEN CASE WHEN s.plan_expires_at IS NULL OR s.plan_expires_at > now() - interval '7 days'
                  THEN 'GRACE' ELSE 'RESTRICTED' END
      WHEN lower(coalesce(eff.plan, 'free')) <> 'free'
           AND lower(coalesce(s.plan_status, 'active')) = 'active'
           AND (s.plan_expires_at IS NULL OR s.plan_expires_at > now())
        THEN 'FULL'
      WHEN s.trial_ends_at IS NOT NULL AND s.trial_ends_at > now() THEN 'TRIAL'
      ELSE 'RESTRICTED'
    END AS access
  FROM s
  LEFT JOIN eff ON true;
$$;
REVOKE ALL ON FUNCTION private.brizu_plano_acesso(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.brizu_plano_acesso(uuid) TO service_role;

-- dz23_plan_state: mesma saída e mesma checagem de quem pode ler; a conta vem
-- da função acima (uma regra só)
CREATE OR REPLACE FUNCTION public.dz23_plan_state(_shop_id uuid)
RETURNS TABLE(vertical text, tier text, status text, trial_ends_at timestamptz, in_trial boolean, access text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT a.vertical, a.tier, a.status, a.trial_ends_at, a.in_trial, a.access
  FROM private.brizu_plano_acesso(_shop_id) a
  WHERE coalesce(auth.role(), '') = 'service_role'
     OR session_user IN ('supabase_admin', 'postgres')
     OR EXISTS (
       SELECT 1 FROM public.shops owner_shop
       WHERE owner_shop.id = _shop_id AND owner_shop.owner_id = auth.uid()
     )
     OR EXISTS (
       SELECT 1 FROM public.shop_members member
       WHERE member.shop_id = _shop_id AND member.user_id = auth.uid()
     );
$$;

-- 2) recurso do plano, resposta real para qualquer chamador interno
CREATE OR REPLACE FUNCTION private.brizu_recurso_liberado(_shop_id uuid, _feature text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce((
    SELECT e.included
    FROM private.brizu_plano_acesso(_shop_id) st
    JOIN public.plan_entitlements e
      ON e.vertical = st.vertical
     AND e.feature  = _feature
     AND e.tier     = CASE WHEN st.access = 'TRIAL' THEN 'trial' ELSE st.tier END
    WHERE st.access IN ('FULL', 'TRIAL', 'GRACE')
    LIMIT 1
  ), false);
$$;
REVOKE ALL ON FUNCTION private.brizu_recurso_liberado(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.brizu_recurso_liberado(uuid, text) TO service_role;

-- versão chamável pelo servidor (Sofia): só service_role
CREATE OR REPLACE FUNCTION public.brizu_recurso_liberado(_shop_id uuid, _feature text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT private.brizu_recurso_liberado(_shop_id, _feature);
$$;
REVOKE ALL ON FUNCTION public.brizu_recurso_liberado(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_recurso_liberado(uuid, text) TO service_role;

-- 2b) Trava com as lojas REAIS: toda loja que hoje tem acesso (paga, em teste
--     ou em carência) precisa continuar com agenda e agendamento online. Pega
--     plano legado, cortesia ou vertical fora da lista acima. Se alguma ficaria
--     bloqueada, a migração para (antes de ligar a regra) e diz quais.
DO $$
DECLARE
  v_afetadas text;
BEGIN
  SELECT string_agg(format('%s (%s/%s/%s)', s.slug, a.vertical, a.tier, a.access), ', ')
    INTO v_afetadas
    FROM public.shops s
    CROSS JOIN LATERAL private.brizu_plano_acesso(s.id) a
   WHERE a.access IN ('FULL', 'TRIAL', 'GRACE')
     AND (NOT private.brizu_recurso_liberado(s.id, 'agenda')
          OR NOT private.brizu_recurso_liberado(s.id, 'link_agendamento')
          -- a Sofia no WhatsApp exige 'whatsapp' além de 'agenda'
          OR NOT private.brizu_recurso_liberado(s.id, 'whatsapp'));
  IF v_afetadas IS NOT NULL THEN
    RAISE EXCEPTION 'lojas com acesso ficariam sem agenda: %', v_afetadas;
  END IF;

  -- Efeito pretendido, mas listado para conferência no deploy: lojas que hoje
  -- aceitam agendamento online e passam a Vitrine (sem plano pago nem teste).
  -- Não para a migração (é a regra decidida); o aviso sai no log do deploy.
  SELECT string_agg(s.slug, ', ' ORDER BY s.slug)
    INTO v_afetadas
    FROM public.shops s
    CROSS JOIN LATERAL private.brizu_plano_acesso(s.id) a
   WHERE a.access = 'RESTRICTED'
     AND s.marketplace_visible
     AND s.bookings_enabled
     AND s.plan_status = 'active';
  IF v_afetadas IS NOT NULL THEN
    RAISE WARNING 'Lojas que passam a Vitrine (sem agendamento online): %', v_afetadas;
  END IF;
END $$;

-- 3) prontidão do agendamento: + motivo 'plan_no_online_booking'
CREATE OR REPLACE FUNCTION public.shop_ready_for_bookings(_shop_id uuid)
RETURNS TABLE(ready boolean, missing text[])
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $_$
DECLARE
  v_missing text[] := '{}';
  v_name text; v_slug text; v_plan_status text;
  v_bookings_enabled boolean; v_ready boolean;
  v_address text; v_city text;
BEGIN
  SELECT s.name, s.slug, s.plan_status, s.bookings_enabled, s.address, s.city
    INTO v_name, v_slug, v_plan_status, v_bookings_enabled, v_address, v_city
  FROM public.shops s WHERE s.id = _shop_id;

  IF NOT FOUND THEN
    v_missing := array_append(v_missing, 'shop_not_found');
    ready := false; missing := v_missing; RETURN NEXT; RETURN;
  END IF;

  IF v_name IS NULL OR length(trim(v_name)) < 2 THEN
    v_missing := array_append(v_missing, 'business_not_configured');
  END IF;
  IF coalesce(nullif(btrim(v_address),''), nullif(btrim(v_city),'')) IS NULL THEN
    v_missing := array_append(v_missing, 'no_location');
  END IF;
  IF v_plan_status <> 'active' THEN
    v_missing := array_append(v_missing, 'plan_not_active');
  END IF;
  -- Vitrine (sem plano pago nem teste ativo): sem agendamento online
  IF NOT private.brizu_recurso_liberado(_shop_id, 'link_agendamento') THEN
    v_missing := array_append(v_missing, 'plan_no_online_booking');
  END IF;
  IF NOT coalesce(v_bookings_enabled, false) THEN
    v_missing := array_append(v_missing, 'bookings_disabled');
  END IF;
  IF v_slug IS NULL OR v_slug !~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$' THEN
    v_missing := array_append(v_missing, 'invalid_slug');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.services sv
    WHERE sv.shop_id = _shop_id AND sv.active = true AND sv.public_visible = true
  ) THEN
    v_missing := array_append(v_missing, 'no_public_active_service');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals p
    WHERE p.shop_id = _shop_id AND p.active = true
  ) THEN
    v_missing := array_append(v_missing, 'no_active_professional');
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.professional_services ps
    JOIN public.services sv
      ON sv.id = ps.service_id AND sv.shop_id = ps.shop_id
    JOIN public.professionals p
      ON p.id = ps.professional_id AND p.shop_id = ps.shop_id
    WHERE ps.shop_id = _shop_id
      AND sv.active = true AND sv.public_visible = true
      AND p.active = true
  ) THEN
    v_missing := array_append(v_missing, 'no_bookable_service_professional');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.business_hours bh
    WHERE bh.shop_id = _shop_id
      AND bh.closed = false
      AND bh.opens_at IS NOT NULL
      AND bh.closes_at IS NOT NULL
  ) THEN
    v_missing := array_append(v_missing, 'no_valid_schedule');
  END IF;

  v_ready := cardinality(v_missing) = 0;
  ready := v_ready; missing := v_missing; RETURN NEXT;
END;
$_$;

-- 4) reserva temporária de horário
CREATE OR REPLACE FUNCTION private.shop_is_bookable(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.shops s
     WHERE s.id = _shop_id
       AND s.marketplace_visible = true
       AND s.plan_status = 'active'
       AND s.bookings_enabled = true
  )
  AND private.brizu_recurso_liberado(_shop_id, 'link_agendamento');
$$;

-- 5) nenhum agendamento novo nem remarcação em loja sem agenda no plano
--    (cancelar, concluir e demais mudanças de situação continuam livres)
CREATE OR REPLACE FUNCTION private.brizu_agenda_exige_plano()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Rotinas do próprio banco (migração, cron, testes SQL): conexão direta como
  -- postgres/supabase_admin e SEM papel da API. Toda chamada que vem pela API
  -- (anon, authenticated, service_role — inclusive a Sofia) passa pela regra.
  -- O app não conecta direto no banco como postgres (só via API).
  IF session_user IN ('postgres', 'supabase_admin')
     AND coalesce(auth.role(), '') NOT IN ('anon', 'authenticated', 'service_role') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at
     AND NEW.ends_at IS NOT DISTINCT FROM OLD.ends_at
     AND NEW.professional_id IS NOT DISTINCT FROM OLD.professional_id
     AND NEW.shop_id IS NOT DISTINCT FROM OLD.shop_id THEN
    RETURN NEW;
  END IF;
  IF NOT private.brizu_recurso_liberado(NEW.shop_id, 'agenda') THEN
    RAISE EXCEPTION 'plan_no_agenda'
      USING ERRCODE = 'P0001',
            HINT = 'Loja sem plano pago nem teste ativo (Vitrine): sem agendamento.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_agenda_exige_plano() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS brizu_agenda_exige_plano ON public.appointments;
CREATE TRIGGER brizu_agenda_exige_plano
  BEFORE INSERT OR UPDATE OF starts_at, ends_at, professional_id, shop_id ON public.appointments
  FOR EACH ROW
  EXECUTE FUNCTION private.brizu_agenda_exige_plano();

-- 6) Catálogo: a página da loja reivindicada continua no ar com qualquer
--    situação de pagamento (decisão: assinatura parada volta a ser Vitrine, não
--    some). Mesmas visões da migração 20261124000700, sem o filtro
--    plan_status = 'active' na visibilidade. O botão de agendar continua
--    dependendo da prontidão (booking_enabled), que agora exige o plano.
--    Tirar a loja do ar segue sendo marketplace_visible = false.
CREATE OR REPLACE VIEW dz23_public_projection.barber_catalog_profiles WITH (security_barrier='true') AS
 SELECT p.id AS profile_id,
    p.id AS pre_registration_id,
    p.claimed_shop_id AS shop_id,
    p.slug,
    COALESCE(s.name, p.name) AS name,
    COALESCE(s.description, p.description) AS description,
    COALESCE(s.address, p.address) AS address,
    p.neighborhood,
    COALESCE(s.city, p.city) AS city,
    COALESCE(s.state, p.state) AS state,
        CASE
            WHEN (p.claimed_shop_id IS NOT NULL) THEN s.phone
            ELSE NULL::text
        END AS phone,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.services
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', ((svc.price * (100)::numeric))::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
               FROM public.services svc
              WHERE ((svc.shop_id = s.id) AND (svc.active = true) AND (svc.public_visible = true))), '[]'::jsonb)
        END AS services,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.opening_hours
            ELSE COALESCE(s.business_hours, '{}'::jsonb)
        END AS opening_hours,
    ( SELECT (item.value ->> 'storage_path'::text)
           FROM jsonb_array_elements(p.media) item(value)
          WHERE (((item.value ->> 'storage_path'::text) IS NOT NULL) AND ((item.value ->> 'storage_status'::text) = ANY (ARRAY['LOCAL_RECONCILED'::text, 'READY'::text])) AND (COALESCE((item.value ->> 'license_status'::text), (item.value ->> 'provenance_status'::text)) = 'APPROVED'::text) AND ((item.value ->> 'brand_review_status'::text) = 'APPROVED_NO_THIRD_PARTY_BRAND'::text) AND (upper(COALESCE((item.value ->> 'detected_brand'::text), ''::text)) <> 'APPBARBER'::text) AND (lower(COALESCE((item.value ->> 'storage_path'::text), ''::text)) !~~ '%appbarber%'::text))
         LIMIT 1) AS image_path,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN 'UNCLAIMED'::text
            WHEN ((p.ownership_verified_at IS NOT NULL) AND (s.claim_status = 'claimed'::text)) THEN 'VERIFIED'::text
            ELSE 'CLAIMED'::text
        END AS claim_state,
    (p.status = 'PUBLISHED'::text) AS published,
    ((p.claimed_shop_id IS NOT NULL) AND (s.bookings_enabled = true) AND (s.marketplace_visible = true) AND (s.plan_status = 'active'::text) AND public.dz23_shop_ready_for_booking(s.id)) AS booking_enabled,
    p.seo_indexable,
    'PRE_REGISTRATION'::text AS source_kind,
    GREATEST(p.updated_at, COALESCE(s.updated_at, p.updated_at)) AS updated_at,
    COALESCE(s.latitude, p.latitude) AS latitude,
    COALESCE(s.longitude, p.longitude) AS longitude,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', COALESCE((item.value ->> 'nome'::text), (item.value ->> 'name'::text)), 'specialty', COALESCE((item.value ->> 'specialty'::text), (item.value ->> 'especialidade'::text)))) AS jsonb_agg
               FROM jsonb_array_elements(p.professionals) item(value)
              WHERE (NULLIF(btrim(COALESCE((item.value ->> 'nome'::text), (item.value ->> 'name'::text))), ''::text) IS NOT NULL)), '[]'::jsonb)
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'photo_url',
                    CASE
                        WHEN (lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text) THEN NULL::text
                        ELSE pro.photo_url
                    END) ORDER BY pro.name) AS jsonb_agg
               FROM public.professionals pro
              WHERE ((pro.shop_id = s.id) AND (pro.active = true))), '[]'::jsonb)
        END AS professionals,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.payment_methods
            ELSE to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[]))
        END AS payment_methods,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.amenities
            ELSE COALESCE(s.amenities, '[]'::jsonb)
        END AS amenities,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN p.social_links
            ELSE '[]'::jsonb
        END AS social_links,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.instagram_url
        END AS instagram_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.facebook_url
        END AS facebook_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.tiktok_url
        END AS tiktok_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.website_url
        END AS website_url,
        CASE
            WHEN (p.claimed_shop_id IS NOT NULL) THEN s.ramos
            ELSE ARRAY['barbearia'::text]
        END AS ramos
   FROM (public.pre_registered_businesses p
     LEFT JOIN public.shops s ON ((s.id = p.claimed_shop_id)))
  WHERE ((p.vertical = 'BARBER'::text) AND (p.catalog_visible = true) AND (p.catalog_classification = 'READY_FOR_CATALOG'::text) AND (p.provenance_status = 'APPROVED'::text) AND (p.status <> ALL (ARRAY['INVALID'::text, 'DUPLICATE'::text, 'OPTED_OUT'::text, 'SUSPENDED'::text])))
UNION ALL
 SELECT s.id AS profile_id,
    NULL::uuid AS pre_registration_id,
    s.id AS shop_id,
    s.slug,
    s.name,
    s.description,
    s.address,
    NULL::text AS neighborhood,
    s.city,
    s.state,
    s.phone,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', ((svc.price * (100)::numeric))::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
           FROM public.services svc
          WHERE ((svc.shop_id = s.id) AND (svc.active = true) AND (svc.public_visible = true))), '[]'::jsonb) AS services,
    COALESCE(s.business_hours, '{}'::jsonb) AS opening_hours,
    COALESCE(s.cover_url, s.logo_url) AS image_path,
    'VERIFIED'::text AS claim_state,
    true AS published,
    ((s.bookings_enabled = true) AND public.dz23_shop_ready_for_booking(s.id)) AS booking_enabled,
    s.seo_indexable,
    'SHOP'::text AS source_kind,
    s.updated_at,
    s.latitude,
    s.longitude,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'photo_url',
                CASE
                    WHEN (lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text) THEN NULL::text
                    ELSE pro.photo_url
                END) ORDER BY pro.name) AS jsonb_agg
           FROM public.professionals pro
          WHERE ((pro.shop_id = s.id) AND (pro.active = true))), '[]'::jsonb) AS professionals,
    to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[])) AS payment_methods,
    COALESCE(s.amenities, '[]'::jsonb) AS amenities,
    '[]'::jsonb AS social_links,
    s.instagram_url,
    s.facebook_url,
    s.tiktok_url,
    s.website_url,
    s.ramos
   FROM public.shops s
  WHERE ((s.marketplace_visible = true) AND (s.claim_status = 'claimed'::text) AND (s.business_type = ANY (ARRAY['barbershop'::text, 'barbearia'::text, 'barber'::text])) AND (NOT (EXISTS ( SELECT 1
           FROM public.pre_registered_businesses p
          WHERE (p.claimed_shop_id = s.id)))));

CREATE OR REPLACE VIEW dz23_public_projection.barber_catalog_profiles_scoped WITH (security_barrier='true') AS
 SELECT profile.profile_id,
    profile.pre_registration_id,
    profile.shop_id,
    profile.slug,
    profile.name,
    profile.description,
    profile.address,
    profile.neighborhood,
    profile.city,
    profile.state,
    profile.phone,
    profile.services,
    profile.opening_hours,
    profile.image_path,
    profile.claim_state,
    profile.published,
    profile.booking_enabled,
    profile.seo_indexable,
    profile.source_kind,
    profile.updated_at,
    profile.latitude,
    profile.longitude,
    profile.professionals,
    profile.payment_methods,
    profile.amenities,
    profile.social_links,
    profile.instagram_url,
    profile.facebook_url,
    profile.tiktok_url,
    profile.website_url,
    profile.ramos
   FROM (dz23_public_projection.barber_catalog_profiles profile
     LEFT JOIN public.pre_registered_businesses preregistration ON ((preregistration.id = profile.pre_registration_id)))
  WHERE (((preregistration.id IS NULL) OR (preregistration.vertical = 'BARBER'::text)) AND ((profile.shop_id IS NULL) OR (EXISTS ( SELECT 1
           FROM public.shops public_shop
          WHERE ((public_shop.id = profile.shop_id) AND (public_shop.marketplace_visible = true) AND (public_shop.claim_status = 'claimed'::text))))));

