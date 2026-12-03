-- Migration 234: camada de projecao publica.
--
-- PROBLEMA (provado por ataque em dz23-drtest, papel anon == chave publicavel
-- que viaja no bundle do navegador; fixture de dois tenants):
--
--  [1] `professionals` e `services` tinham policy "public reads active"
--      (qual: active = true) valendo para anon E authenticated. RLS filtra
--      LINHAS, nunca COLUNAS -> qualquer visitante lia, de TODOS os tenants:
--        professionals.commission_pct = 42.5  e  professionals.user_id (o UUID
--        de auth do profissional), services.commission_pct = 33.3.
--      Um usuario logado de outro tenant lia o mesmo.
--
--  [2] `shops` tinha "public marketplace read" -> anon lia as 74 colunas da
--      tabela, incluindo cnpj, legal_name, email, owner_id, plan,
--      mp_preapproval_id, trial_ends_at, whatsapp_instance de TODAS as lojas.
--      Nenhuma tela usa a tabela base: o app le sempre `marketplace_shops`,
--      que ja expoe so o subconjunto publico.
--
--  [3] `v_low_stock` e uma view SEM security_invoker (roda como o dono,
--      supabase_admin) e com SELECT concedido a anon -> a RLS de `products`
--      era contornada por completo. Provado: leitura direta de products = 0
--      linhas; pela view = o produto do outro tenant, com nome e estoque.
--
--  [4] As views publicas usam security_invoker=on, entao dependiam das
--      policies acima. Como anon nao tem policy em `appointments`, os
--      contadores vinham SEMPRE ZERO: shop_public_kpis.appointments_completed
--      = 0 e marketplace_top_services.bookings_count = 0 com o valor real = 1.
--      A pagina publica da loja exibia numeros fabricados (tela-casca).
--
--  [5] anon tinha INSERT/UPDATE/DELETE/TRUNCATE nessas tabelas e nas views
--      (as views public_* sao auto-updatable). So a RLS segurava a escrita.
--
-- CORRECAO: as views publicas passam a ser a UNICA porta de entrada anonima,
-- rodando como dono (a propria definicao vira o filtro de colunas e de linhas),
-- SELECT-only; as tabelas base perdem a leitura cross-tenant e o anon perde
-- qualquer grant nelas. Membros continuam lendo o proprio tenant pelas policies
-- "members read" / "owner write", que nao sao tocadas.
--
-- Nao ha DROP de tabela, coluna ou dado.

-- ============================================================
-- [A] Projecao publica: definicao explicita + roda como dono
-- ============================================================

-- security_barrier impede que um predicado do chamador (funcao "leaky") seja
-- avaliado antes do filtro da view e vaze linha que a view esconderia.

CREATE OR REPLACE VIEW public.public_professionals
WITH (security_invoker = false, security_barrier = true) AS
  SELECT id, shop_id, name, specialty, photo_url, active, created_at, updated_at
    FROM public.professionals
   WHERE active = true;
-- fora da projecao, de proposito: commission_pct (dado comercial) e user_id
-- (UUID de auth do profissional).

CREATE OR REPLACE VIEW public.public_services
WITH (security_invoker = false, security_barrier = true) AS
  SELECT id, shop_id, name, category, price, duration_minutes, active, created_at, updated_at
    FROM public.services
   WHERE active = true
     AND public_visible = true;
-- public_visible existia na tabela mas NENHUMA policy ou view a consultava:
-- marcar um servico como nao-publico nao tinha efeito nenhum. Agora tem.
-- O default da coluna e true, entao nada que esta publico hoje sai do ar.

ALTER VIEW public.marketplace_shops             SET (security_invoker = false, security_barrier = true);
ALTER VIEW public.marketplace_shop_stats        SET (security_invoker = false, security_barrier = true);
ALTER VIEW public.marketplace_top_professionals SET (security_invoker = false, security_barrier = true);
ALTER VIEW public.marketplace_top_services      SET (security_invoker = false, security_barrier = true);

-- KPIs publicos: passam a contar de verdade, mas apenas de loja que esta
-- de fato publicada no marketplace (antes qualquer shop_id respondia).
CREATE OR REPLACE VIEW public.shop_public_kpis
WITH (security_invoker = false, security_barrier = true) AS
  SELECT s.id AS shop_id,
         s.slug,
         EXTRACT(year FROM age(now(), s.created_at))::integer AS years_in_business,
         COALESCE((SELECT count(DISTINCT a.client_id) FROM public.appointments a
                    WHERE a.shop_id = s.id AND a.status = 'completed'::appointment_status), 0)::integer AS clients_served,
         COALESCE((SELECT count(*) FROM public.appointments a
                    WHERE a.shop_id = s.id AND a.status = 'completed'::appointment_status), 0)::integer AS appointments_completed,
         COALESCE((SELECT count(*) FROM public.professionals p
                    WHERE p.shop_id = s.id AND p.active = true), 0)::integer AS active_professionals,
         COALESCE((SELECT count(*) FROM public.shop_reviews r
                    WHERE r.shop_id = s.id), 0)::integer AS reviews_count,
         COALESCE((SELECT round(avg(r.rating), 2) FROM public.shop_reviews r
                    WHERE r.shop_id = s.id), 0::numeric) AS avg_rating
    FROM public.shops s
   WHERE s.marketplace_visible = true
     AND s.plan_status = 'active';

-- ============================================================
-- [B] As views publicas sao SOMENTE LEITURA
-- ============================================================
-- Obrigatorio agora que rodam como dono: public_professionals e public_services
-- sao views simples, portanto auto-updatable. Com security_invoker=false um
-- INSERT/UPDATE/DELETE atraves delas seria checado contra o DONO da view
-- (supabase_admin) -> escrita anonima contornando a RLS. Os grants ficam
-- reduzidos a SELECT.

REVOKE ALL ON public.public_professionals          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.public_services               FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.marketplace_shops             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.marketplace_shop_stats        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.marketplace_top_professionals FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.marketplace_top_services      FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.shop_public_kpis              FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.public_professionals          TO anon, authenticated;
GRANT SELECT ON public.public_services               TO anon, authenticated;
GRANT SELECT ON public.marketplace_shops             TO anon, authenticated;
GRANT SELECT ON public.marketplace_shop_stats        TO anon, authenticated;
GRANT SELECT ON public.marketplace_top_professionals TO anon, authenticated;
GRANT SELECT ON public.marketplace_top_services      TO anon, authenticated;
GRANT SELECT ON public.shop_public_kpis              TO anon, authenticated;

-- ============================================================
-- [C] Tabelas base perdem a leitura cross-tenant
-- ============================================================
DROP POLICY IF EXISTS "Pro: public reads active"      ON public.professionals;
DROP POLICY IF EXISTS "Srv: public reads active"      ON public.services;
DROP POLICY IF EXISTS "Shops: public marketplace read" ON public.shops;

-- anon nao tem mais nenhum motivo para tocar nas tabelas base.
REVOKE ALL ON public.professionals FROM anon;
REVOKE ALL ON public.services      FROM anon;
REVOKE ALL ON public.shops         FROM anon;

-- ============================================================
-- [D] v_low_stock deixa de contornar a RLS de products
-- ============================================================
ALTER VIEW public.v_low_stock SET (security_invoker = true, security_barrier = true);
REVOKE ALL ON public.v_low_stock FROM PUBLIC, anon;
GRANT SELECT ON public.v_low_stock TO authenticated, service_role;
