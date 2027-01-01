-- =============================================================================
-- BRIZU — BUSCA DA VITRINE SEM ACENTO NEM CAIXA (20261124003115)
--
-- "ceilandia" acha Ceilândia, "SAO PAULO" acha São Paulo, "degrade" acha Degradê: cidade, bairro,
-- texto livre (nome, endereço, serviços, ramos) e serviço, nas duas buscas e na conferência do dia.
--
-- 1) private.brizu_normalizar_busca(texto): translate das letras acentuadas MAIÚSCULAS e minúsculas
--    ANTES do lower (sob collation C o lower não converte não-ASCII), espaços colapsados, btrim;
--    vazio vira NULL. Só funções imutáveis (translate, lower, regexp_replace com padrão fixo, btrim):
--    IMMUTABLE de verdade. Pontuação fica (o texto livre usa a sintaxe do websearch_to_tsquery).
--    Não reusa a do blog (apaga toda a pontuação e mudaria o blog) nem a brizu_normalizar_nome
--    (IBGE; troca hífen e apóstrofo por espaço e é fechada a todos os papéis).
-- 2) Colunas geradas STORED cidade_busca (shops, pre_registered_businesses) e bairro_busca
--    (pre_registered_businesses); btree em shops.cidade_busca. As views do catálogo as expõem
--    com a MESMA origem das colunas que já mostram: cidade_busca vem da loja quando a city vem da
--    loja (city = COALESCE(loja, pré-cadastro)), senão do pré-cadastro; bairro_busca só do pré-cadastro, como neighborhood (no ramo da loja é NULL, como
--    o neighborhood). Nenhum dado novo sai: são formas normalizadas de city e neighborhood, que a
--    view já mostra; as buscas tiram as duas da resposta.
-- 3) Cidade e bairro por IGUALDADE (coluna gerada = valor pronto em variável): desce pela
--    security_barrier, como a UF da 3100, sem LEAKPROOF nem índice de expressão. Antes era ILIKE
--    com o texto do usuário (não descia; "%" virava curinga). Texto livre e serviço: normalizador
--    dos dois lados; não descem pela barreira (custo de antes, R58).
-- 4) ADD COLUMN gerada STORED reescreve shops e pre_registered_businesses com lock ACCESS
--    EXCLUSIVE, que dura a reescrita inteira. lock_timeout de 5 s limita a ESPERA pelo lock;
--    statement_timeout de 60 s limita cada comando (a reescrita inclusive): estourou, tudo volta.
--    Medido em banco descartável (roteiro, item 1.34); roda na janela com o app parado.
-- Rollback: docs/deploy/rollback/20261124003115-desfaz-busca-sem-acento.sql.
-- =============================================================================
BEGIN;
-- lock_timeout limita só a ESPERA pelo lock; statement_timeout limita cada comando, inclusive a
-- reescrita da tabela sob ACCESS EXCLUSIVE: passou do prazo, a transação inteira volta e nada muda
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE FUNCTION private.brizu_normalizar_busca(_texto text)
  RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  SET search_path TO 'pg_catalog'
  AS $$
  SELECT nullif(btrim(regexp_replace(
           lower(translate(_texto,
                           'áàâãäåāéèêëēíìîïīóòôõöøōúùûüūçñýÿÁÀÂÃÄÅĀÉÈÊËĒÍÌÎÏĪÓÒÔÕÖØŌÚÙÛÜŪÇÑÝŸ',
                           'aaaaaaaeeeeeiiiiiooooooouuuuucnyyAAAAAAAEEEEEIIIIIOOOOOOOUUUUUCNYY')),
           '\s+', ' ', 'g')), '')
$$;
COMMENT ON FUNCTION private.brizu_normalizar_busca(text) IS
  'Texto da busca da vitrine sem acento nem caixa (maiúsculas acentuadas antes do lower), espaços colapsados; vazio vira NULL. Usada nas colunas geradas cidade_busca/bairro_busca e nas buscas.';
ALTER FUNCTION private.brizu_normalizar_busca(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_normalizar_busca(text) FROM PUBLIC, anon, authenticated, service_role;
-- as buscas rodam como quem chama (search_barber_catalog é SECURITY INVOKER) e normalizam o pedido
GRANT EXECUTE ON FUNCTION private.brizu_normalizar_busca(text) TO anon, authenticated, service_role;

ALTER TABLE public.shops
  ADD COLUMN cidade_busca text GENERATED ALWAYS AS (private.brizu_normalizar_busca(city)) STORED;
ALTER TABLE public.pre_registered_businesses
  ADD COLUMN cidade_busca text GENERATED ALWAYS AS (private.brizu_normalizar_busca(city)) STORED,
  ADD COLUMN bairro_busca text GENERATED ALWAYS AS (private.brizu_normalizar_busca(neighborhood)) STORED;
COMMENT ON COLUMN public.shops.cidade_busca IS
  'city sem acento nem caixa (private.brizu_normalizar_busca), para a busca da vitrine por igualdade.';
COMMENT ON COLUMN public.pre_registered_businesses.cidade_busca IS
  'city sem acento nem caixa (private.brizu_normalizar_busca), para a busca da vitrine por igualdade.';
COMMENT ON COLUMN public.pre_registered_businesses.bairro_busca IS
  'neighborhood sem acento nem caixa (private.brizu_normalizar_busca), para a busca da vitrine por igualdade.';
CREATE INDEX idx_shops_cidade_busca
  ON public.shops USING btree (cidade_busca) WHERE cidade_busca IS NOT NULL;
-- só o da loja: no ramo do pré-cadastro a view escolhe entre loja e pré-cadastro, o que índice não
-- serve; ali o filtro já desce até a junção, antes de montar a linha (é isso que pesava)

CREATE OR REPLACE VIEW dz23_public_projection.barber_catalog_profiles WITH (security_barrier='true') AS
 SELECT p.id AS profile_id,
    p.id AS pre_registration_id,
    p.claimed_shop_id AS shop_id,
    p.slug,
    COALESCE(s.name, p.name) AS name,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE COALESCE(s.description, p.description)
        END AS description,
    COALESCE(s.address, p.address) AS address,
    p.neighborhood,
    COALESCE(s.city, p.city) AS city,
    COALESCE(s.state, p.state) AS state,
        CASE
            WHEN (p.claimed_shop_id IS NOT NULL) THEN s.phone
            ELSE NULL::text
        END AS phone,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', ((svc.price * (100)::numeric))::bigint, 'duracao_min', svc.duration_minutes) ORDER BY svc.name) AS jsonb_agg
               FROM public.services svc
              WHERE ((svc.shop_id = s.id) AND (svc.active = true) AND (svc.public_visible = true))), '[]'::jsonb)
        END AS services,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '{}'::jsonb
            ELSE COALESCE(s.business_hours, '{}'::jsonb)
        END AS opening_hours,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE ( SELECT (item.value ->> 'storage_path'::text)
                   FROM jsonb_array_elements(p.media) item(value)
                  WHERE (((item.value ->> 'storage_path'::text) IS NOT NULL) AND ((item.value ->> 'storage_status'::text) = ANY (ARRAY['LOCAL_RECONCILED'::text, 'READY'::text])) AND (COALESCE((item.value ->> 'license_status'::text), (item.value ->> 'provenance_status'::text)) = 'APPROVED'::text) AND ((item.value ->> 'brand_review_status'::text) = 'APPROVED_NO_THIRD_PARTY_BRAND'::text) AND (upper(COALESCE((item.value ->> 'detected_brand'::text), ''::text)) <> 'APPBARBER'::text) AND (lower(COALESCE((item.value ->> 'storage_path'::text), ''::text)) !~~ '%appbarber%'::text))
                 LIMIT 1)
        END AS image_path,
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
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL
            ELSE COALESCE(s.latitude, p.latitude)
        END AS latitude,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL
            ELSE COALESCE(s.longitude, p.longitude)
        END AS longitude,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'foto_propria', (SELECT perfil.foto_profissional_caminho FROM public.profiles perfil WHERE perfil.id = pro.user_id), 'photo_url',
                    CASE
                        WHEN (lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text) THEN NULL::text
                        ELSE pro.photo_url
                    END) ORDER BY pro.name) AS jsonb_agg
               FROM public.professionals pro
              WHERE ((pro.shop_id = s.id) AND (pro.active = true))), '[]'::jsonb)
        END AS professionals,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[]))
        END AS payment_methods,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(s.amenities, '[]'::jsonb)
        END AS amenities,
    '[]'::jsonb AS social_links,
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
        END AS ramos,
        CASE
            WHEN (s.city IS NOT NULL) THEN s.cidade_busca
            ELSE p.cidade_busca
        END AS cidade_busca,
    p.bairro_busca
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
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'foto_propria', (SELECT perfil.foto_profissional_caminho FROM public.profiles perfil WHERE perfil.id = pro.user_id), 'photo_url',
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
    s.ramos,
    s.cidade_busca,
    NULL::text AS bairro_busca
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
    profile.ramos,
    profile.cidade_busca,
    profile.bairro_busca
   FROM (dz23_public_projection.barber_catalog_profiles profile
     LEFT JOIN public.pre_registered_businesses preregistration ON ((preregistration.id = profile.pre_registration_id)))
  WHERE (((preregistration.id IS NULL) OR (preregistration.vertical = 'BARBER'::text)) AND ((profile.shop_id IS NULL) OR (EXISTS ( SELECT 1
           FROM public.shops public_shop
          WHERE ((public_shop.id = profile.shop_id) AND (public_shop.marketplace_visible = true) AND (public_shop.claim_status = 'claimed'::text))))));

CREATE OR REPLACE VIEW public.barber_catalog_profiles_scoped WITH (security_invoker='true', security_barrier='true') AS
 SELECT profile_id,
    pre_registration_id,
    shop_id,
    slug,
    name,
    description,
    address,
    neighborhood,
    city,
    state,
    phone,
    services,
    opening_hours,
    image_path,
    claim_state,
    published,
    booking_enabled,
    seo_indexable,
    source_kind,
    updated_at,
    latitude,
    longitude,
    professionals,
    payment_methods,
    amenities,
    social_links,
    instagram_url,
    facebook_url,
    tiktok_url,
    website_url,
    ramos,
    cidade_busca,
    bairro_busca
   FROM dz23_public_projection.barber_catalog_profiles_scoped;

CREATE OR REPLACE FUNCTION public.brizu_catalogo_atende_no_dia(_shop_id uuid, _data date, _servico text DEFAULT NULL::text)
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
            -- o nome pedido sem acento nem caixa (20261124003115), o mesmo da busca
            AND (private.brizu_normalizar_busca(_servico) IS NULL
                 OR private.brizu_normalizar_busca(sv.name)
                    LIKE '%' || private.brizu_normalizar_busca(_servico) || '%')
       )
      FROM dia
  ), false);
$$;

REVOKE ALL ON FUNCTION public.brizu_catalogo_atende_no_dia(uuid, date, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_catalogo_atende_no_dia(uuid, date, text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.search_barber_catalog(_query text DEFAULT NULL::text, _state text DEFAULT NULL::text, _city text DEFAULT NULL::text, _neighborhood text DEFAULT NULL::text, _service text DEFAULT NULL::text, _availability boolean DEFAULT NULL::boolean, _page integer DEFAULT 0, _page_size integer DEFAULT 24, _data date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
  v_uf text;
  v_ufs text[];
  v_cidade text;
  v_bairro text;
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
  -- Cidade e bairro sem acento nem caixa (20261124003115): igualdade com as colunas geradas
  -- cidade_busca e bairro_busca, contra um valor pronto em variável; desce pela barreira da view
  -- como a UF (antes era ILIKE, que não desce: o catálogo inteiro era montado antes do filtro).
  v_cidade := private.brizu_normalizar_busca(left(coalesce(_city, ''), 100));
  v_bairro := private.brizu_normalizar_busca(left(coalesce(_neighborhood, ''), 100));
  RETURN (
  WITH args AS (
    SELECT
      private.brizu_normalizar_busca(left(coalesce(_query, ''), 120)) AS query,
      nullif(upper(btrim(left(coalesce(_state, ''), 2))), '') AS state,
      private.brizu_normalizar_busca(left(coalesce(_service, ''), 100)) AS service,
      greatest(0, coalesce(_page, 0)) AS page,
      least(48, greatest(1, coalesce(_page_size, 24))) AS page_size
  ), filtered AS (
    SELECT profile.*
    FROM public.barber_catalog_profiles_scoped profile
    CROSS JOIN args
    WHERE (
      args.query IS NULL OR
      -- texto livre sem acento nem caixa dos dois lados (nome, endereço, bairro, cidade, UF,
      -- serviços e ramos); não desce pela barreira: o custo é o de antes (R58)
      to_tsvector(
        'simple',
        coalesce(private.brizu_normalizar_busca(
          coalesce(profile.name, '') || ' ' || coalesce(profile.address, '') || ' ' ||
          coalesce(profile.neighborhood, '') || ' ' || coalesce(profile.city, '') || ' ' ||
          coalesce(profile.state, '') || ' ' || coalesce(profile.services::text, '') || ' ' ||
          public.brizu_ramos_texto(profile.ramos)
        ), '')
      ) @@ websearch_to_tsquery('simple', args.query)
    )
      AND (v_ufs IS NULL OR profile.state = ANY (v_ufs))
      AND (args.state IS NULL OR upper(profile.state) = args.state)
      AND (v_cidade IS NULL OR profile.cidade_busca = v_cidade)
      AND (v_bairro IS NULL OR profile.bairro_busca = v_bairro)
      AND (args.service IS NULL
           OR private.brizu_normalizar_busca(profile.services::text) LIKE '%' || args.service || '%')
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
    'items', coalesce((SELECT jsonb_agg(to_jsonb(paged) - 'cidade_busca' - 'bairro_busca')
                         FROM paged), '[]'::jsonb),
    'total', (SELECT total FROM counted),
    'page', (SELECT page FROM args),
    'page_size', (SELECT page_size FROM args)
  ));
END;
$$;

CREATE OR REPLACE FUNCTION public.search_barber_catalog_nearby(_query text DEFAULT NULL::text, _state text DEFAULT NULL::text, _city text DEFAULT NULL::text, _neighborhood text DEFAULT NULL::text, _service text DEFAULT NULL::text, _availability boolean DEFAULT NULL::boolean, _page integer DEFAULT 0, _page_size integer DEFAULT 24, _latitude double precision DEFAULT NULL::double precision, _longitude double precision DEFAULT NULL::double precision, _radius_km integer DEFAULT NULL::integer, _data date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_uf text;
  v_ufs text[];
  v_cidade text;
  v_bairro text;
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
  -- Cidade e bairro sem acento nem caixa (20261124003115): igualdade com as colunas geradas
  -- cidade_busca e bairro_busca, contra um valor pronto em variável; desce pela barreira da view
  -- como a UF (antes era ILIKE, que não desce: o catálogo inteiro era montado antes do filtro).
  v_cidade := private.brizu_normalizar_busca(left(coalesce(_city, ''), 100));
  v_bairro := private.brizu_normalizar_busca(left(coalesce(_neighborhood, ''), 100));
  RETURN (
  WITH args AS (
    SELECT
      private.brizu_normalizar_busca(left(coalesce(_query, ''), 120)) AS query,
      nullif(upper(btrim(left(coalesce(_state, ''), 2))), '') AS state,
      private.brizu_normalizar_busca(left(coalesce(_service, ''), 100)) AS service,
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
      -- texto livre sem acento nem caixa dos dois lados (nome, endereço, bairro, cidade, UF,
      -- serviços e ramos); não desce pela barreira: o custo é o de antes (R58)
      to_tsvector(
        'simple',
        coalesce(private.brizu_normalizar_busca(
          coalesce(profile.name, '') || ' ' || coalesce(profile.address, '') || ' ' ||
          coalesce(profile.neighborhood, '') || ' ' || coalesce(profile.city, '') || ' ' ||
          coalesce(profile.state, '') || ' ' || coalesce(profile.services::text, '') || ' ' ||
          public.brizu_ramos_texto(profile.ramos)
        ), '')
      ) @@ websearch_to_tsquery('simple', args.query)
    )
      AND (args.state IS NULL OR upper(profile.state) = args.state)
      AND (v_cidade IS NULL OR profile.cidade_busca = v_cidade)
      AND (v_bairro IS NULL OR profile.bairro_busca = v_bairro)
      AND (args.service IS NULL
           OR private.brizu_normalizar_busca(profile.services::text) LIKE '%' || args.service || '%')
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
    'items', coalesce((SELECT jsonb_agg(to_jsonb(paged) - 'cidade_busca' - 'bairro_busca')
                         FROM paged), '[]'::jsonb),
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
