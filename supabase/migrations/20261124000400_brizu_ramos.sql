-- =============================================================================
-- BRIZU — RAMOS DE ATIVIDADE (multi-ramo)
--
-- O banco herdado tem dois "motores" separados por shops.business_type:
--   'barbearia'          -> motor do Barber (é o código deste app)
--   'salao' / 'estetica' -> motor do DZ23 Beleza (outro app, que sai de cena)
-- Cerca de 60 funções e gatilhos decidem regra por esse valor. Em vez de reescrever
-- todos, no Brizu TODA empresa roda no motor do app (business_type = 'barbearia',
-- que passa a significar só "motor") e o ramo de verdade fica em shops.ramos.
--
-- shops.ramos aceita mais de um ramo (ex.: salão + unhas), como no questionário do
-- protótipo. O primeiro é o ramo principal. A lista é a mesma de src/lib/ramos.ts
-- (há teste conferindo as duas).
--
-- Conferido no backup de 2026-11-23: a produção só tem 2 lojas de teste
-- (1 'barbearia', 1 'salao'); nada é apagado aqui. A de salão passa para o motor
-- do app com ramos = {salao}.
-- =============================================================================

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS ramos text[] NOT NULL DEFAULT ARRAY['barbearia']::text[];

-- lojas antigas do motor Beleza ficam com o ramo correspondente
UPDATE public.shops SET ramos = ARRAY['salao']::text[]
 WHERE business_type = 'salao' AND ramos = ARRAY['barbearia']::text[];
UPDATE public.shops SET ramos = ARRAY['estetica']::text[]
 WHERE business_type = 'estetica' AND ramos = ARRAY['barbearia']::text[];

ALTER TABLE public.shops DROP CONSTRAINT IF EXISTS shops_ramos_validos;
ALTER TABLE public.shops ADD CONSTRAINT shops_ramos_validos CHECK (
  cardinality(ramos) BETWEEN 1 AND 17
  AND array_position(ramos, NULL) IS NULL
  AND ramos <@ ARRAY[
    'barbearia', 'salao', 'nails', 'cilios', 'estetica', 'tattoo', 'massagem',
    'maquiagem', 'depilacao', 'micro', 'clinica', 'podologia', 'bronze',
    'academia', 'aulas', 'holistico', 'cursos'
  ]::text[]
);

COMMENT ON COLUMN public.shops.ramos IS
  'Brizu: ramos de atividade da empresa (o primeiro é o principal). Lista em src/lib/ramos.ts.';
COMMENT ON COLUMN public.shops.business_type IS
  'Motor de regras herdado. No Brizu toda empresa nova usa ''barbearia'' (motor do app); o ramo real está em ramos.';

-- Lojas antigas do motor Beleza passam para o motor do app (o ramo já foi guardado
-- acima). Sem isso, a trava abaixo deixaria essas lojas impossíveis de alterar.
-- O link (slug) é único por motor: se colidir com uma loja do motor do app, ganha
-- como sufixo o id da loja (32 caracteres, único), até 60 caracteres no total.
-- O gatilho de colunas privilegiadas libera a sessão
-- 'postgres' que roda a migração. (Revisão do Codex, 2026-11-23.)
-- Loja antiga ligada a pré-cadastro de outra vertical: o gatilho
-- prevent_claimed_shop_vertical_change recusaria a troca. Não há nenhuma na
-- produção (backup 2026-11-23: 0 pré-cadastros); se aparecer, para aqui com aviso
-- claro em vez de falhar no meio (revisão do Codex).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.shops AS s
      JOIN public.pre_registered_businesses AS p ON p.claimed_shop_id = s.id
     WHERE s.business_type IN ('salao', 'estetica')
  ) THEN
    RAISE EXCEPTION 'brizu_ramos: loja antiga do motor Beleza ligada a pré-cadastro; converter os dois juntos antes';
  END IF;
END $$;

UPDATE public.shops AS antiga
   SET slug = CASE
         WHEN antiga.slug IS NOT NULL AND EXISTS (
           SELECT 1 FROM public.shops AS outra
            WHERE outra.business_type = 'barbearia'
              AND outra.slug = antiga.slug
              AND outra.id <> antiga.id
         ) THEN left(antiga.slug, 27) || '-' || replace(antiga.id::text, '-', '')
         ELSE antiga.slug
       END,
       business_type = 'barbearia'
 WHERE antiga.business_type IN ('salao', 'estetica');

-- Toda loja (antiga e nova) usa o motor do app, inclusive inserção direta pelo
-- navegador, que a política "owner insert" permite.
ALTER TABLE public.shops DROP CONSTRAINT IF EXISTS shops_motor_brizu;
ALTER TABLE public.shops
  ADD CONSTRAINT shops_motor_brizu CHECK (business_type = 'barbearia');

-- O navegador não cria mais empresa no motor Beleza (o app Brizu não opera esse motor).
REVOKE ALL ON FUNCTION public.create_beauty_shop_with_owner(_name text, _slug text, _phone text)
  FROM PUBLIC, anon, authenticated;

-- Criação da empresa pelo cadastro do Brizu: mesmas travas de identidade de
-- public.create_shop_with_owner, e já grava os ramos na mesma transação.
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

COMMENT ON FUNCTION public.brizu_criar_empresa(text, text, text[], text) IS
  'Brizu: cria a empresa do usuário verificado (motor do app) já com os ramos escolhidos.';

REVOKE ALL ON FUNCTION public.brizu_criar_empresa(text, text, text[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_criar_empresa(text, text, text[], text) TO authenticated, service_role;

-- Vitrine pública: a página da empresa mostra os ramos. Mesmas visões do schema
-- inicial, só com a coluna ramos no fim (CREATE OR REPLACE mantém as permissões).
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
    ramos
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
    ramos
   FROM dz23_public_projection.marketplace_shops;
