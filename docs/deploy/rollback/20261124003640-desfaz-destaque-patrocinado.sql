-- Rollback da 20261124003640 (destaque patrocinado): a vitrine volta a ler shops.marketplace_premium.
-- ORDEM OBRIGATÓRIA:
--   1. COPIE este arquivo (ele some do repositório no passo 2);
--   2. reverta TODOS os commits do destaque e publique essa versão: app, ACL do corte
--      (scripts/cutover/reconciliar-acl-funcoes.sql, sem as rotinas brizu_destaque*), tipos e listas de teste;
--   3. só então rode a cópia no banco.
-- Fora dessa ordem, a ACL do corte cita rotinas que não existem mais e o app chama rotinas apagadas.
-- É uma transação só: falhou qualquer passo, nada muda. Rodar de novo depois de desfeito dá erro e também não muda.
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

-- Histórico que só cresce. A referência de pagamento NÃO é única aqui: aplicar e desfazer de novo pode trazer a mesma
-- outra vez. Quem impede duas ativações do mesmo pagamento é a tabela viva; a devolução abaixo não lê este arquivo.
CREATE TABLE IF NOT EXISTS private.brizu_destaques_arquivados (
  id uuid PRIMARY KEY,
  shop_id uuid NOT NULL,
  uf text NOT NULL,
  city_slug text NOT NULL,
  ramo text NOT NULL,
  dias smallint NOT NULL,
  inicio timestamptz NOT NULL,
  fim timestamptz NOT NULL,
  origem text NOT NULL,
  referencia_pagamento text,
  preco_cents integer,
  criado_em timestamptz NOT NULL,
  criado_por uuid,
  encerrado_em timestamptz,
  encerrado_por uuid,
  motivo_encerramento text
);
ALTER TABLE private.brizu_destaques_arquivados ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_destaques_arquivados FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.brizu_destaques_arquivados (
  id, shop_id, uf, city_slug, ramo, dias, inicio, fim, origem, referencia_pagamento, preco_cents, criado_em,
  criado_por, encerrado_em, encerrado_por, motivo_encerramento)
SELECT id, shop_id, uf, city_slug, ramo, dias, inicio, fim, origem, referencia_pagamento, preco_cents, criado_em,
  criado_por, encerrado_em, encerrado_por, motivo_encerramento
  FROM private.brizu_destaques
ON CONFLICT (id) DO NOTHING;

-- o gatilho sai antes, para a devolução abaixo não apagar marcas enquanto elas são lidas
DROP TRIGGER brizu_destaque_premium_mudou ON public.shops;
-- Só o que está MARCADO como gravado por um destaque, devolvido ao valor que havia antes. Valor posto por fora
-- não tem marca e não é tocado. Um anterior que já venceu volta desligado.
-- DE PROPÓSITO: loja em que houve escrita de fora durante o destaque (mesmo só na data) perdeu a marca e fica como
-- está, inclusive com marketplace_premium ligado. Para revisar à mão, se quiser:
--   SELECT shop_id FROM private.brizu_destaques_arquivados a JOIN public.shops s ON s.id = a.shop_id
--    WHERE s.marketplace_premium;
UPDATE public.shops s SET marketplace_premium = m.anterior_premium AND coalesce(m.anterior_ate > now(), true),
       marketplace_premium_until = m.anterior_ate
  FROM private.brizu_destaque_marcas m
 WHERE m.shop_id = s.id;
-- aviso para conferir à mão: lojas que tiveram destaque e seguem com premium ligado (posto por fora)
DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(s.id::text, ', ') INTO v FROM public.shops s
   WHERE s.marketplace_premium AND s.id IN (SELECT d.shop_id FROM private.brizu_destaques d);
  IF v IS NOT NULL THEN
    RAISE NOTICE 'Conferir: premium ligado por fora em lojas que tiveram destaque: %', v;
  END IF;
END $$;
DROP FUNCTION private.brizu_destaque_premium_mudou();
DROP TABLE private.brizu_destaque_marcas;

DROP FUNCTION public.brizu_destaque_da_loja(uuid);
DROP FUNCTION public.brizu_destaque_buscar(text);
DROP FUNCTION public.brizu_destaque_painel();
DROP FUNCTION public.brizu_destaque_configurar(boolean, integer, integer, integer, integer, integer);
DROP FUNCTION public.brizu_destaque_encerrar(uuid, text);
DROP FUNCTION public.brizu_destaque_ativar_compra(uuid, text, integer, text);
DROP FUNCTION private.brizu_destaque_conciliacao_pronta();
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
