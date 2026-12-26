-- TEC-16: o filtro de cidade do marketplace vai para o banco, ANTES do limite.
--
-- listMarketplaceShops pedia ao banco as 200 primeiras lojas da UF (destaque e
-- nome) e só depois filtrava a cidade em JavaScript, comparando slugs. Uma cidade
-- cujas lojas não coubessem nessas 200 sumia do site: 200 lojas de São Paulo na
-- frente e a única loja de Registro (mesma UF) não aparecia em /buscar/sp/registro.
--
-- 1. public.brizu_slug_cidade(texto): o MESMO slug de citySlug()
--    (src/lib/marketplace/verticals.ts): decomposição NFD, sem marcas de acento
--    (U+0300 a U+036F), minúsculas, tudo que não é [a-z0-9] vira um hífen, sem
--    hífen nas pontas. "São José dos Campos" e "SAO JOSE DOS CAMPOS" dão
--    sao-jose-dos-campos. IMMUTABLE: só depende do texto.
-- 2. A coluna city_slug no fim das duas visões do marketplace (CREATE OR REPLACE
--    só acrescenta coluna no fim; as visões que selecionam colunas nomeadas de
--    public.marketplace_shops não mudam). A elegibilidade (visível, plano ativo,
--    pronta para agendar) continua a mesma: só a projeção ganha a coluna.
BEGIN;

CREATE OR REPLACE FUNCTION public.brizu_slug_cidade(_cidade text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'pg_catalog'
AS $$
  SELECT btrim(
    regexp_replace(
      -- COLLATE "C": minúsculas só de A-Z, as mesmas em qualquer banco (o que não
      -- é ASCII depois de tirar os acentos vira hífen do mesmo jeito)
      lower(regexp_replace(normalize(coalesce(_cidade, ''), NFD), '[̀-ͯ]', '', 'g') COLLATE "C"),
      '[^a-z0-9]+', '-', 'g'
    ),
    '-'
  );
$$;

COMMENT ON FUNCTION public.brizu_slug_cidade(text) IS
  'Brizu: slug da cidade como citySlug() do app (NFD sem acento, minúsculas, [^a-z0-9]+ vira hífen). Filtro de cidade do marketplace no banco (TEC-16).';

REVOKE ALL ON FUNCTION public.brizu_slug_cidade(text) FROM PUBLIC;
-- a coluna city_slug das visões públicas chama a função com os direitos de quem lê
GRANT EXECUTE ON FUNCTION public.brizu_slug_cidade(text) TO anon, authenticated, service_role;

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
    public.brizu_slug_cidade(city) AS city_slug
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
    city_slug
   FROM dz23_public_projection.marketplace_shops;

COMMIT;
