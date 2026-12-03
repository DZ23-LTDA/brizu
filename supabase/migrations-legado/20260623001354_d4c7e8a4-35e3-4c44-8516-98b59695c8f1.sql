
-- ============================================================
-- FASE 130I — SECURITY GATE UNBLOCK
-- Remove exposições críticas: shops/professionals/services
-- ============================================================

-- BLOCO 01 — SHOPS
-- Remove a policy pública da tabela base. Toda leitura pública
-- passa a usar a view marketplace_shops (somente colunas seguras).
DROP POLICY IF EXISTS "Shops: public marketplace read" ON public.shops;
REVOKE SELECT ON public.shops FROM anon;

-- A view marketplace_shops já existe. Garantir grants e marcar
-- como security_invoker=off (default) para que respeite o owner
-- e bypasse RLS da base table apenas pelas colunas seguras.
GRANT SELECT ON public.marketplace_shops TO anon, authenticated;

-- BLOCO 02 — PROFESSIONALS
-- Remove ambas as policies que expunham user_id a anon.
DROP POLICY IF EXISTS "Pro: anon read" ON public.professionals;
DROP POLICY IF EXISTS "Prof: public read" ON public.professionals;
REVOKE SELECT ON public.professionals FROM anon;

-- Cria view pública sem user_id e sem commission_pct.
CREATE OR REPLACE VIEW public.public_professionals AS
SELECT
  id,
  shop_id,
  name,
  specialty,
  photo_url,
  active,
  created_at,
  updated_at
FROM public.professionals
WHERE active = true;

GRANT SELECT ON public.public_professionals TO anon, authenticated;

-- BLOCO 03 — SERVICES
-- Remove policy que expunha commission_pct a anon.
DROP POLICY IF EXISTS "Srv: public read" ON public.services;
REVOKE SELECT ON public.services FROM anon;

-- Cria view pública sem commission_pct.
CREATE OR REPLACE VIEW public.public_services AS
SELECT
  id,
  shop_id,
  name,
  category,
  price,
  duration_minutes,
  active,
  created_at,
  updated_at
FROM public.services
WHERE active = true;

GRANT SELECT ON public.public_services TO anon, authenticated;

-- Documentação de auditoria
COMMENT ON VIEW public.public_professionals IS
  'Public marketplace view of professionals — excludes user_id and commission_pct. Used by anon clients on /agendar and /b routes.';
COMMENT ON VIEW public.public_services IS
  'Public marketplace view of services — excludes commission_pct. Used by anon clients on /agendar and /b routes.';
