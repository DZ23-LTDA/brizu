-- P0 DE PRODUÇÃO: a página pública de agendamento do Beleza (/agendar/$shopSlug)
-- estava QUEBRADA para todos os salões. bookingApi.getShopBySlug pedia
-- `description` em marketplace_shops; a view não expunha a coluna, o PostgREST
-- devolvia 400 (42703) e — como esse erro É lido — a tela renderizava
-- "Agendamento Indisponível" em vez do salão. Nenhum cliente conseguia agendar.
--
-- shops.description já existe e é conteúdo de vitrine, exatamente o que esta
-- view projeta. A coluna entra no FIM: CREATE OR REPLACE VIEW só permite
-- acrescentar. reloptions são reafirmadas para não se perderem na substituição.
create or replace view public.marketplace_shops
with (security_invoker = false, security_barrier = true) as
  select id, slug, name, business_type, logo_url, cover_url, primary_color,
         branding, address, city, state, zip, latitude, longitude, phone,
         whatsapp_status, instagram_url, facebook_url, tiktok_url, website_url,
         public_domain, business_hours, marketplace_premium, created_at,
         updated_at, amenities, payment_methods, description
  from public.shops
  where marketplace_visible = true and plan_status = 'active'::text;
