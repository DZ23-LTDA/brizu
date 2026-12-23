-- =============================================================================
-- BRIZU — R57 F1: BUSCA "TEM HORÁRIO NO DIA" E BUSCA PERTO MAIS BARATA
--
-- 1) Pré-filtro por DIA nas duas buscas da vitrine (search_barber_catalog e
--    search_barber_catalog_nearby): parâmetro novo _data (dia local da loja). Com ele, só
--    entram lojas com agendamento online na vitrine (booking_enabled da view) que, NAQUELE dia:
--    têm expediente no dia da semana (mesma regra de "dia com expediente" do motor e da 3035),
--    não estão fechadas o dia inteiro (bloqueio da loja inteira cobrindo o dia local) e têm um
--    serviço ativo e visível, com o nome pedido em _service quando houver, ligado a um
--    profissional ativo (professional_services, a regra da gravação pública e do motor, R57 F0).
--    É um pré-filtro: "pode ter vaga". O horário exato é do motor (F2), que confere tudo.
--    Dia fora da janela (passado no fuso da loja, ou mais de 30 dias à frente): nenhuma loja.
-- 2) A conferência do dia é public.brizu_catalogo_atende_no_dia, SECURITY DEFINER: a busca pública
--    roda como anon, que não lê business_hours, bloqueios nem vínculos. Ela devolve SÓ um booleano,
--    calculado de dados que a página da loja já mostra (horário de funcionamento, serviços e
--    equipe), nunca agenda, cliente ou ocupação.
-- 3) Busca perto: caixa de latitude/longitude que contém o círculo, antes do haversine, e índices
--    btree em shops e pre_registered_businesses (latitude, longitude). Mesmo resultado (o haversine
--    continua decidindo), menos linhas para calcular.
-- 4) Assinatura nova (parâmetro a mais): DROP das antigas e CREATE com os MESMOS GRANTs
--    (search_barber_catalog: anon, authenticated, service_role; _nearby: só service_role). Os
--    corpos são os da 20261124000700 com os acréscimos acima; brizu_ramos_texto não muda.
-- Rollback: docs/deploy/rollback/20261124003100-desfaz-busca-tem-horario.sql.
-- =============================================================================
BEGIN;

CREATE INDEX IF NOT EXISTS idx_shops_lat_lon
  ON public.shops USING btree (latitude, longitude)
  WHERE latitude IS NOT NULL AND longitude IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_prb_lat_lon
  ON public.pre_registered_businesses USING btree (latitude, longitude)
  WHERE latitude IS NOT NULL AND longitude IS NOT NULL;

CREATE FUNCTION public.brizu_catalogo_atende_no_dia(_shop_id uuid, _data date, _servico text DEFAULT NULL::text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  COST 500
  SET search_path TO ''
  AS $$
  WITH loja AS (
    SELECT s.id, nullif(pg_catalog.btrim(s.timezone), '') AS tz
      FROM public.shops AS s
     WHERE s.id = _shop_id AND _data IS NOT NULL
       -- só loja que a vitrine mostra com agendamento: o que o booking_enabled da view exige em CADA
       -- ramo (visível, agendamento ligado, pronta; o ramo do pré-cadastro pede plano ativo e o da loja
       -- pede loja reivindicada, daí o OU, que não tira da busca nenhuma loja com booking_enabled).
       -- Chamada direta pelo anônimo com o id de uma loja oculta, sem agendamento ou sem plano e não
       -- reivindicada devolve falso e não revela expediente nem serviço dela.
       AND s.marketplace_visible = true
       AND s.bookings_enabled = true
       AND (s.plan_status = 'active' OR s.claim_status = 'claimed')
       AND public.dz23_shop_ready_for_booking(s.id)
  ), dia AS (
    SELECT loja.id, loja.tz,
           (pg_catalog.now() AT TIME ZONE loja.tz)::date AS hoje
      FROM loja
     WHERE loja.tz IS NOT NULL
       -- o fuso é único (shops_timezone_unico_chk, 1480): a comparação barata vem antes; só a loja
       -- antiga divergente paga a consulta a pg_timezone_names (fuso inválido nunca vira erro na busca)
       AND (loja.tz = 'America/Sao_Paulo'
            OR EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names AS z WHERE z.name = loja.tz))
  )
  SELECT coalesce((
    SELECT _data >= dia.hoje AND _data <= dia.hoje + 30
       -- expediente no dia da semana: a mesma regra de "dia com expediente" do motor (3035)
       AND EXISTS (
         SELECT 1 FROM public.business_hours AS h
          WHERE h.shop_id = dia.id
            AND h.weekday = extract(dow FROM _data)::int
            AND h.closed = false
            AND h.opens_at IS NOT NULL
            AND h.closes_at IS NOT NULL
            AND NOT (floor(extract(epoch FROM h.closes_at) / 60) = floor(extract(epoch FROM h.opens_at) / 60)
                 AND floor(extract(epoch FROM h.closes_at) / 60) <> 0)
       )
       -- a loja inteira fechada o dia local todo (feriado, "outro dia fechado")
       AND NOT EXISTS (
         SELECT 1 FROM public.barber_schedule_blocks AS b
          WHERE b.shop_id = dia.id
            AND b.professional_id IS NULL
            AND b.starts_at <= (_data::timestamp AT TIME ZONE dia.tz)
            AND b.ends_at >= ((_data + 1)::timestamp AT TIME ZONE dia.tz)
       )
       -- um serviço (o pedido, quando houver) ativo, visível e feito por alguém ativo
       AND EXISTS (
         SELECT 1
           FROM public.services AS sv
           JOIN public.professional_services AS ps
             ON ps.shop_id = sv.shop_id AND ps.service_id = sv.id
           JOIN public.professionals AS p
             ON p.id = ps.professional_id AND p.shop_id = ps.shop_id
          WHERE sv.shop_id = dia.id
            AND sv.active = true
            AND sv.public_visible = true
            AND p.active = true
            AND (nullif(pg_catalog.btrim(_servico), '') IS NULL
                 OR sv.name ILIKE '%' || pg_catalog.btrim(_servico) || '%')
       )
      FROM dia
  ), false);
$$;

COMMENT ON FUNCTION public.brizu_catalogo_atende_no_dia(uuid, date, text) IS
  'R57 F1: a loja pode ter horário neste dia local? Expediente no dia da semana, sem fechamento do dia inteiro e com um serviço (o pedido) feito por alguém ativo; dia entre hoje e hoje+30 no fuso da loja. Só booleano, de dados que a página da loja já mostra. Usada pelas buscas da vitrine (que rodam como anon).';
REVOKE ALL ON FUNCTION public.brizu_catalogo_atende_no_dia(uuid, date, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_catalogo_atende_no_dia(uuid, date, text) TO anon, authenticated, service_role;

DROP FUNCTION public.search_barber_catalog(text, text, text, text, text, boolean, integer, integer);
DROP FUNCTION public.search_barber_catalog_nearby(text, text, text, text, text, boolean, integer, integer, double precision, double precision, integer);

CREATE FUNCTION public.search_barber_catalog(_query text DEFAULT NULL::text, _state text DEFAULT NULL::text, _city text DEFAULT NULL::text, _neighborhood text DEFAULT NULL::text, _service text DEFAULT NULL::text, _availability boolean DEFAULT NULL::boolean, _page integer DEFAULT 0, _page_size integer DEFAULT 24, _data date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
  v_uf text;
  v_ufs text[];
BEGIN
  -- Pré-filtro de UF que DESCE pela barreira da view (security_barrier): igualdade de texto
  -- (operador leakproof) contra um valor pronto. Lista as grafias cuja maiúscula é a UF pedida (só
  -- letras A-Z: "DF" -> DF, Df, dF, df); o filtro original upper(state) = UF continua valendo depois.
  -- UF fora de A-Z: sem pré-filtro (fica só o filtro original, mais lento, mesmo resultado).
  v_uf := nullif(upper(btrim(left(coalesce(_state, ''), 2))), '');
  IF v_uf ~ '^[A-Z]{1,2}$' THEN
    SELECT array_agg(DISTINCT g) INTO v_ufs
      FROM (SELECT a || b AS g
              FROM unnest(ARRAY[substr(v_uf, 1, 1), lower(substr(v_uf, 1, 1))]) a
             CROSS JOIN unnest(CASE WHEN length(v_uf) = 2
                                    THEN ARRAY[substr(v_uf, 2, 1), lower(substr(v_uf, 2, 1))]
                                    ELSE ARRAY[''] END) b) x;
  END IF;
  RETURN (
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
      AND (v_ufs IS NULL OR profile.state = ANY (v_ufs))
      AND (args.state IS NULL OR upper(profile.state) = args.state)
      AND (args.city IS NULL OR profile.city ILIKE args.city)
      AND (args.neighborhood IS NULL OR profile.neighborhood ILIKE args.neighborhood)
      AND (args.service IS NULL OR profile.services::text ILIKE '%' || args.service || '%')
      AND (_availability IS NULL OR profile.booking_enabled = _availability)
      AND (_data IS NULL OR (
        profile.shop_id IS NOT NULL
        AND profile.booking_enabled = true
        AND public.brizu_catalogo_atende_no_dia(profile.shop_id, _data, args.service)
      ))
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
  ));
END;
$$;

CREATE FUNCTION public.search_barber_catalog_nearby(_query text DEFAULT NULL::text, _state text DEFAULT NULL::text, _city text DEFAULT NULL::text, _neighborhood text DEFAULT NULL::text, _service text DEFAULT NULL::text, _availability boolean DEFAULT NULL::boolean, _page integer DEFAULT 0, _page_size integer DEFAULT 24, _latitude double precision DEFAULT NULL::double precision, _longitude double precision DEFAULT NULL::double precision, _radius_km integer DEFAULT NULL::integer, _data date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_uf text;
  v_ufs text[];
  v_lat double precision;
  v_lon double precision;
  v_raio integer;
  v_lat_min double precision;
  v_lat_max double precision;
  v_lon_min double precision;
  v_lon_max double precision;
BEGIN
  -- Pré-filtro de UF que DESCE pela barreira da view (security_barrier): igualdade de texto
  -- (operador leakproof) contra um valor pronto. Lista as grafias cuja maiúscula é a UF pedida (só
  -- letras A-Z: "DF" -> DF, Df, dF, df); o filtro original upper(state) = UF continua valendo depois.
  -- UF fora de A-Z: sem pré-filtro (fica só o filtro original, mais lento, mesmo resultado).
  v_uf := nullif(upper(btrim(left(coalesce(_state, ''), 2))), '');
  IF v_uf ~ '^[A-Z]{1,2}$' THEN
    SELECT array_agg(DISTINCT g) INTO v_ufs
      FROM (SELECT a || b AS g
              FROM unnest(ARRAY[substr(v_uf, 1, 1), lower(substr(v_uf, 1, 1))]) a
             CROSS JOIN unnest(CASE WHEN length(v_uf) = 2
                                    THEN ARRAY[substr(v_uf, 2, 1), lower(substr(v_uf, 2, 1))]
                                    ELSE ARRAY[''] END) b) x;
  END IF;
  -- Caixa (lat/lon) que CONTÉM o círculo do raio, calculada AQUI em variáveis: a comparação de coluna
  -- com valor pronto usa operador leakproof e desce pela barreira da view até as tabelas (com os
  -- limites calculados dentro da consulta, a divisão e o cos não são leakproof e o filtro só rodava
  -- depois de montar o catálogo inteiro). 111.195 km por grau no raio 6371 km; a largura em longitude
  -- usa a latitude mais longe do equador da caixa, para nunca cortar um ponto que o haversine aceita.
  -- O haversine continua decidindo quem fica.
  v_lat := CASE WHEN _latitude BETWEEN -90 AND 90 THEN _latitude END;
  v_lon := CASE WHEN _longitude BETWEEN -180 AND 180 THEN _longitude END;
  v_raio := least(100, greatest(1, coalesce(_radius_km, 100)));
  IF v_lat IS NOT NULL AND v_lon IS NOT NULL THEN
    v_lat_min := v_lat - v_raio / 111.195;
    v_lat_max := v_lat + v_raio / 111.195;
    v_lon_min := v_lon - v_raio / (111.195 * greatest(0.01, cos(radians(least(89.0, abs(v_lat) + v_raio / 111.195)))));
    v_lon_max := v_lon + v_raio / (111.195 * greatest(0.01, cos(radians(least(89.0, abs(v_lat) + v_raio / 111.195)))));
    -- o círculo cruza ±180° ou chega perto do polo (ali o cos de 89° já não cobre o círculo): sem
    -- limite de longitude, só o de latitude
    IF v_lon_min < -180 OR v_lon_max > 180 OR abs(v_lat) + v_raio / 111.195 >= 89 THEN
      v_lon_min := -180;
      v_lon_max := 180;
    END IF;
  END IF;
  RETURN (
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
    WHERE (v_lat_min IS NULL OR (
      profile.latitude BETWEEN v_lat_min AND v_lat_max
      AND profile.longitude BETWEEN v_lon_min AND v_lon_max
    ))
      AND (v_ufs IS NULL OR profile.state = ANY (v_ufs))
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
      AND (_data IS NULL OR (
        profile.shop_id IS NOT NULL
        AND profile.booking_enabled = true
        AND public.brizu_catalogo_atende_no_dia(profile.shop_id, _data, args.service)
      ))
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
  ));
END;
$$;

REVOKE ALL ON FUNCTION public.search_barber_catalog(text, text, text, text, text, boolean, integer, integer, date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_barber_catalog(text, text, text, text, text, boolean, integer, integer, date) TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.search_barber_catalog_nearby(text, text, text, text, text, boolean, integer, integer, double precision, double precision, integer, date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_barber_catalog_nearby(text, text, text, text, text, boolean, integer, integer, double precision, double precision, integer, date) TO service_role;

COMMIT;
