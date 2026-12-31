-- Rollback da 20261124003640 (destaque patrocinado): a vitrine volta a ler shops.marketplace_premium.
-- Ordem: primeiro volte o app, depois rode este roteiro.
-- "Volte o app" = reverter o commit inteiro: a ACL do corte, os tipos e as listas de teste saem junto.
-- O histórico (concessões, compras e referências de pagamento) é COPIADO para private.brizu_destaques_arquivados,
-- sem acesso para ninguém além do dono do banco, antes de as tabelas saírem.
-- A coluna destaque_posicao FICA nas duas visões, sempre nula: tirá-la exigiria derrubar as visões que dependem
-- delas (barber/beauty_marketplace_shops e a política das avaliações públicas), e coluna a mais não afeta ninguém.
BEGIN;
SET LOCAL lock_timeout = '10s';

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
    NULL::text AS phone,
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
    booking_start_with_professional,
    NULL::integer AS destaque_posicao
   FROM (public.shops shop
     LEFT JOIN private.brizu_prontidao_loja pr ON ((pr.shop_id = shop.id)))
  WHERE ((shop.marketplace_visible = true) AND CASE WHEN (pr.reavaliar_em > now()) THEN pr.pronta ELSE public.dz23_shop_ready_for_booking(shop.id) END AND (NOT (EXISTS ( SELECT 1
           FROM private.perfis_escondidos escondido
          WHERE (escondido.shop_id = shop.id)))));

CREATE TABLE IF NOT EXISTS private.brizu_destaques_arquivados (LIKE private.brizu_destaques);
ALTER TABLE private.brizu_destaques_arquivados ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_destaques_arquivados FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.brizu_destaques_arquivados SELECT * FROM private.brizu_destaques;

-- Só o que um destaque gravou (a data é o fim dele): valor posto por fora, com outra data ou sem data, fica.
-- O que uma concessão tenha sobrescrito não volta: antes da 003640 nada no app gravava essas colunas.
UPDATE public.shops s SET marketplace_premium = false, marketplace_premium_until = NULL
 WHERE EXISTS (SELECT 1 FROM private.brizu_destaques d
                WHERE d.shop_id = s.id AND d.fim = s.marketplace_premium_until);

DROP FUNCTION public.brizu_destaque_da_loja(uuid);
DROP FUNCTION public.brizu_destaque_buscar(text);
DROP FUNCTION public.brizu_destaque_painel();
DROP FUNCTION public.brizu_destaque_configurar(boolean, integer, integer, integer, integer, integer);
DROP FUNCTION public.brizu_destaque_encerrar(uuid, text);
DROP FUNCTION public.brizu_destaque_ativar_compra(uuid, text, integer, text);
DROP FUNCTION public.brizu_destaque_conceder(uuid, text, integer);
DROP FUNCTION private.brizu_destaque_criar(uuid, text, integer, text, text, integer, uuid);
DROP FUNCTION public.brizu_destaques_no_ar();
DROP FUNCTION private.brizu_destaques_em(timestamptz);
DROP FUNCTION private.brizu_destaque_elegivel(uuid);
DROP TABLE private.brizu_destaques;
DROP TABLE private.brizu_destaque_pacotes;
DROP TABLE private.brizu_destaque_config;

COMMIT;

NOTIFY pgrst, 'reload schema';
