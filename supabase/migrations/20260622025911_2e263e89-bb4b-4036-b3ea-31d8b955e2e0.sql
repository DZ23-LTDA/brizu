
CREATE OR REPLACE VIEW public.marketplace_top_services
WITH (security_invoker = true)
AS
SELECT
  s.id AS service_id,
  s.shop_id,
  s.name,
  s.price,
  s.duration_minutes,
  s.category,
  COALESCE(COUNT(a.id), 0)::int AS bookings_count
FROM public.services s
JOIN public.shops sh ON sh.id = s.shop_id
LEFT JOIN public.appointments a
  ON a.service_id = s.id
 AND a.created_at >= now() - interval '90 days'
 AND a.status IN ('confirmed','completed','pending')
WHERE s.active = true
  AND sh.marketplace_visible = true
  AND sh.plan_status = 'active'
GROUP BY s.id, s.shop_id, s.name, s.price, s.duration_minutes, s.category;

GRANT SELECT ON public.marketplace_top_services TO anon, authenticated;

CREATE OR REPLACE VIEW public.marketplace_top_professionals
WITH (security_invoker = true)
AS
SELECT
  p.id AS professional_id,
  p.shop_id,
  p.name,
  p.photo_url,
  p.specialty,
  COALESCE(COUNT(a.id), 0)::int AS bookings_count
FROM public.professionals p
JOIN public.shops sh ON sh.id = p.shop_id
LEFT JOIN public.appointments a
  ON a.professional_id = p.id
 AND a.created_at >= now() - interval '90 days'
 AND a.status IN ('confirmed','completed','pending')
WHERE p.active = true
  AND sh.marketplace_visible = true
  AND sh.plan_status = 'active'
GROUP BY p.id, p.shop_id, p.name, p.photo_url, p.specialty;

GRANT SELECT ON public.marketplace_top_professionals TO anon, authenticated;
