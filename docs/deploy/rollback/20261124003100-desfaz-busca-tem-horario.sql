-- Desfaz a 20261124003100 (R57 F1: busca "tem horário no dia" e caixa da busca perto).
-- Volta as duas buscas da vitrine à assinatura e ao corpo da 20261124000700 (sem _data, sem a caixa),
-- com os MESMOS GRANTs de antes (search_barber_catalog: anon, authenticated, service_role; _nearby: só
-- service_role), e apaga a função do dia e os dois índices de latitude/longitude.
-- Antes de rodar: o servidor (src/lib/loja/catalogo-perto.functions.ts e barber-catalog.server.ts) não
-- pode estar mandando _data, senão a chamada falha por parâmetro desconhecido. Uma transação só.
-- O roteiro de corte scripts/cutover/reconciliar-acl-funcoes.sql desta versão cita as assinaturas
-- novas e a brizu_catalogo_atende_no_dia: depois deste rollback, use o roteiro da versão anterior (ou
-- tire dele essas 6 linhas e devolva as 4 das assinaturas antigas, as mesmas GRANTs daqui).
BEGIN;

DROP FUNCTION IF EXISTS public.search_barber_catalog(text, text, text, text, text, boolean, integer, integer, date);
DROP FUNCTION IF EXISTS public.search_barber_catalog_nearby(text, text, text, text, text, boolean, integer, integer, double precision, double precision, integer, date);
DROP FUNCTION IF EXISTS public.brizu_catalogo_atende_no_dia(uuid, date, text);

CREATE OR REPLACE FUNCTION public.search_barber_catalog(_query text DEFAULT NULL::text, _state text DEFAULT NULL::text, _city text DEFAULT NULL::text, _neighborhood text DEFAULT NULL::text, _service text DEFAULT NULL::text, _availability boolean DEFAULT NULL::boolean, _page integer DEFAULT 0, _page_size integer DEFAULT 24) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
  WITH args AS (
    SELECT
      nullif(btrim(left(coalesce(_query, ''), 120)), '') AS query,
      nullif(upper(btrim(left(coalesce(_state, ''), 2))), '') AS state,
      nullif(btrim(left(coalesce(_city, ''), 100)), '') AS city,
      nullif(btrim(left(coalesce(_neighborhood, ''), 100)), '') AS neighborhood,
      nullif(btrim(left(coalesce(_service, ''), 100)), '') AS service,
      greatest(0, coalesce(_page, 0)) AS page,
      least(48, greatest(1, coalesce(_page_size, 24))) AS page_size
  ), filtered AS (
    SELECT profile.*
    FROM public.barber_catalog_profiles_scoped profile
    CROSS JOIN args
    WHERE (
      args.query IS NULL OR
      to_tsvector(
        'simple',
        coalesce(profile.name, '') || ' ' || coalesce(profile.address, '') || ' ' ||
        coalesce(profile.neighborhood, '') || ' ' || coalesce(profile.city, '') || ' ' ||
        coalesce(profile.state, '') || ' ' || coalesce(profile.services::text, '') || ' ' ||
        public.brizu_ramos_texto(profile.ramos)
      ) @@ websearch_to_tsquery('simple', args.query)
    )
      AND (args.state IS NULL OR upper(profile.state) = args.state)
      AND (args.city IS NULL OR profile.city ILIKE args.city)
      AND (args.neighborhood IS NULL OR profile.neighborhood ILIKE args.neighborhood)
      AND (args.service IS NULL OR profile.services::text ILIKE '%' || args.service || '%')
      AND (_availability IS NULL OR profile.booking_enabled = _availability)
  ), counted AS (
    SELECT count(*)::integer AS total FROM filtered
  ), paged AS (
    SELECT filtered.*
    FROM filtered
    CROSS JOIN args
    ORDER BY
      filtered.booking_enabled DESC,
      filtered.claim_state <> 'UNCLAIMED' DESC,
      filtered.name,
      filtered.profile_id
    OFFSET (SELECT page * page_size FROM args)
    LIMIT (SELECT page_size FROM args)
  )
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(to_jsonb(paged)) FROM paged), '[]'::jsonb),
    'total', (SELECT total FROM counted),
    'page', (SELECT page FROM args),
    'page_size', (SELECT page_size FROM args)
  );
$$;


CREATE OR REPLACE FUNCTION public.search_barber_catalog_nearby(_query text DEFAULT NULL::text, _state text DEFAULT NULL::text, _city text DEFAULT NULL::text, _neighborhood text DEFAULT NULL::text, _service text DEFAULT NULL::text, _availability boolean DEFAULT NULL::boolean, _page integer DEFAULT 0, _page_size integer DEFAULT 24, _latitude double precision DEFAULT NULL::double precision, _longitude double precision DEFAULT NULL::double precision, _radius_km integer DEFAULT NULL::integer) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH args AS (
    SELECT
      nullif(btrim(left(coalesce(_query, ''), 120)), '') AS query,
      nullif(upper(btrim(left(coalesce(_state, ''), 2))), '') AS state,
      nullif(btrim(left(coalesce(_city, ''), 100)), '') AS city,
      nullif(btrim(left(coalesce(_neighborhood, ''), 100)), '') AS neighborhood,
      nullif(btrim(left(coalesce(_service, ''), 100)), '') AS service,
      greatest(0, coalesce(_page, 0)) AS page,
      least(48, greatest(1, coalesce(_page_size, 24))) AS page_size,
      CASE WHEN _latitude BETWEEN -90 AND 90 THEN _latitude END AS latitude,
      CASE WHEN _longitude BETWEEN -180 AND 180 THEN _longitude END AS longitude,
      least(100, greatest(1, coalesce(_radius_km, 100))) AS radius_km
  ), with_distance AS (
    SELECT profile.*,
      CASE
        WHEN args.latitude IS NULL OR args.longitude IS NULL
          OR profile.latitude IS NULL OR profile.longitude IS NULL THEN NULL::double precision
        ELSE 6371 * acos(least(1, greatest(-1,
          cos(radians(args.latitude)) * cos(radians(profile.latitude)) *
          cos(radians(profile.longitude) - radians(args.longitude)) +
          sin(radians(args.latitude)) * sin(radians(profile.latitude))
        )))
      END AS distance_km
    FROM public.barber_catalog_profiles_scoped profile
    CROSS JOIN args
  ), filtered AS (
    SELECT profile.*
    FROM with_distance profile
    CROSS JOIN args
    WHERE (
      args.query IS NULL OR
      to_tsvector(
        'simple',
        coalesce(profile.name, '') || ' ' || coalesce(profile.address, '') || ' ' ||
        coalesce(profile.neighborhood, '') || ' ' || coalesce(profile.city, '') || ' ' ||
        coalesce(profile.state, '') || ' ' || coalesce(profile.services::text, '') || ' ' ||
        public.brizu_ramos_texto(profile.ramos)
      ) @@ websearch_to_tsquery('simple', args.query)
    )
      AND (args.state IS NULL OR upper(profile.state) = args.state)
      AND (args.city IS NULL OR profile.city ILIKE args.city)
      AND (args.neighborhood IS NULL OR profile.neighborhood ILIKE args.neighborhood)
      AND (args.service IS NULL OR profile.services::text ILIKE '%' || args.service || '%')
      AND (_availability IS NULL OR profile.booking_enabled = _availability)
      AND (args.latitude IS NULL OR args.longitude IS NULL OR profile.distance_km <= args.radius_km)
  ), counted AS (
    SELECT count(*)::integer AS total FROM filtered
  ), paged AS (
    SELECT filtered.*
    FROM filtered
    CROSS JOIN args
    ORDER BY
      CASE WHEN args.latitude IS NOT NULL AND args.longitude IS NOT NULL
        THEN filtered.distance_km END ASC NULLS LAST,
      filtered.booking_enabled DESC,
      filtered.claim_state <> 'UNCLAIMED' DESC,
      filtered.name,
      filtered.profile_id
    OFFSET (SELECT page * page_size FROM args)
    LIMIT (SELECT page_size FROM args)
  )
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(to_jsonb(paged)) FROM paged), '[]'::jsonb),
    'total', (SELECT total FROM counted),
    'page', (SELECT page FROM args),
    'page_size', (SELECT page_size FROM args)
  );
$$;

REVOKE ALL ON FUNCTION public.search_barber_catalog(text, text, text, text, text, boolean, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_barber_catalog(text, text, text, text, text, boolean, integer, integer) TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.search_barber_catalog_nearby(text, text, text, text, text, boolean, integer, integer, double precision, double precision, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_barber_catalog_nearby(text, text, text, text, text, boolean, integer, integer, double precision, double precision, integer) TO service_role;

DROP INDEX IF EXISTS public.idx_shops_lat_lon;
DROP INDEX IF EXISTS public.idx_prb_lat_lon;

COMMIT;
