-- =============================================================================
-- F27-6 fatia 5: a loja pode pedir que o cliente escolha PRIMEIRO o profissional.
--
-- 1) shops.booking_start_with_professional (boolean, padrão false: nada muda
--    para quem não ligar);
-- 2) a coluna entra no FIM das duas visões do marketplace (o /agendar já lê
--    marketplace_shops: nenhum pedido novo para saber a ordem);
-- 3) brizu_definir_inicio_pelo_profissional: quem liga é a dona ou a gerência
--    (o UPDATE direto de shops continua só da dona);
-- 4) list_public_booking_team: profissionais com os serviços que cada um faz,
--    com os mesmos filtros de list_public_booking_professionals.
--
-- Rollback: docs/deploy/rollback/20261124002770-desfaz-inicio-pelo-profissional.sql
-- =============================================================================
BEGIN;
SET LOCAL lock_timeout = '15s';

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS booking_start_with_professional boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.shops.booking_start_with_professional IS
  'Agendamento público começa pela escolha do profissional (F27-6).';

CREATE OR REPLACE VIEW dz23_public_projection.marketplace_shops WITH (security_barrier='true') AS
 SELECT id,
    slug,
    name,
    business_type,
    logo_url,
    cover_url,
    primary_color,
    NULL::jsonb AS branding,
    address,
    city,
    state,
    zip,
    latitude,
    longitude,
    phone,
    NULL::text AS whatsapp_status,
    instagram_url,
    facebook_url,
    tiktok_url,
    website_url,
    public_domain,
    business_hours,
    marketplace_premium,
    NULL::timestamp with time zone AS created_at,
    updated_at,
    amenities,
    payment_methods,
    description,
    seo_indexable,
    ramos,
    public.brizu_slug_cidade(city) AS city_slug,
    booking_start_with_professional
   FROM public.shops shop
  WHERE ((marketplace_visible = true) AND (plan_status = 'active'::text) AND public.dz23_shop_ready_for_booking(id));

CREATE OR REPLACE VIEW public.marketplace_shops WITH (security_barrier='true', security_invoker='false') AS
 SELECT id,
    slug,
    name,
    business_type,
    logo_url,
    cover_url,
    primary_color,
    branding,
    address,
    city,
    state,
    zip,
    latitude,
    longitude,
    phone,
    whatsapp_status,
    instagram_url,
    facebook_url,
    tiktok_url,
    website_url,
    public_domain,
    business_hours,
    marketplace_premium,
    created_at,
    updated_at,
    amenities,
    payment_methods,
    description,
    seo_indexable,
    ramos,
    city_slug,
    booking_start_with_professional
   FROM dz23_public_projection.marketplace_shops;

CREATE OR REPLACE FUNCTION public.brizu_definir_inicio_pelo_profissional(_shop_id uuid, _valor boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_manager(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF _valor IS NULL THEN
    RAISE EXCEPTION 'invalid_value' USING ERRCODE = '22023';
  END IF;
  UPDATE public.shops SET booking_start_with_professional = _valor WHERE id = _shop_id;
  RETURN _valor;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_definir_inicio_pelo_profissional(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_definir_inicio_pelo_profissional(uuid, boolean)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_public_booking_team(_shop_id uuid)
RETURNS TABLE(id uuid, name text, photo_url text, specialty text, service_ids uuid[])
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT p.id, p.name, p.photo_url, p.specialty, array_agg(sv.id ORDER BY sv.id)
  FROM public.professionals p
  JOIN public.professional_services ps
    ON ps.shop_id = p.shop_id
   AND ps.professional_id = p.id
  JOIN public.services sv
    ON sv.shop_id = ps.shop_id
   AND sv.id = ps.service_id
  JOIN public.shops sh ON sh.id = p.shop_id
  WHERE p.shop_id = _shop_id
    AND p.active = true
    AND sv.active = true
    AND sv.public_visible = true
    AND sh.marketplace_visible = true
    AND sh.plan_status = 'active'
    AND sh.bookings_enabled = true
    -- só a loja que pede o profissional primeiro publica a equipe inteira
    AND sh.booking_start_with_professional = true
    -- a mesma prontidão da vitrine: loja que ainda não agenda não expõe a equipe
    AND public.dz23_shop_ready_for_booking(sh.id)
  GROUP BY p.id
  ORDER BY p.name, p.id;
$$;

REVOKE ALL ON FUNCTION public.list_public_booking_team(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_public_booking_team(uuid)
  TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
