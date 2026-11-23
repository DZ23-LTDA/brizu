
CREATE TABLE IF NOT EXISTS public.wa_otp_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  consumed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '10 minutes'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wa_otp_codes_phone_idx ON public.wa_otp_codes (phone, created_at DESC);
GRANT ALL ON public.wa_otp_codes TO service_role;
ALTER TABLE public.wa_otp_codes ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE VIEW public.customer_360 AS
SELECT
  c.id AS client_id,
  c.shop_id,
  c.name,
  c.phone,
  c.email,
  c.auth_user_id,
  c.reliability_score,
  c.total_completed,
  c.total_no_shows,
  c.total_canceled,
  COALESCE(la.points, 0) AS loyalty_points,
  COALESCE(la.cashback_cents, 0) AS loyalty_cashback_cents,
  (SELECT COUNT(*) FROM public.appointments a WHERE a.client_id = c.id) AS appointments_total,
  (SELECT MAX(a.starts_at) FROM public.appointments a WHERE a.client_id = c.id AND a.status = 'completed') AS last_visit_at,
  (SELECT COUNT(*) FROM public.whatsapp_conversations w WHERE w.client_id = c.id) AS conversations_total,
  (SELECT MAX(w.last_message_at) FROM public.whatsapp_conversations w WHERE w.client_id = c.id) AS last_message_at,
  (SELECT AVG(r.rating)::numeric(3,2) FROM public.shop_reviews r WHERE r.shop_id = c.shop_id AND r.user_id = c.auth_user_id) AS avg_review_rating,
  (SELECT a.professional_id FROM public.appointments a
     WHERE a.client_id = c.id AND a.status = 'completed'
     GROUP BY a.professional_id ORDER BY COUNT(*) DESC LIMIT 1) AS favorite_professional_id,
  (SELECT a.service_id FROM public.appointments a
     WHERE a.client_id = c.id AND a.status = 'completed'
     GROUP BY a.service_id ORDER BY COUNT(*) DESC LIMIT 1) AS favorite_service_id
FROM public.clients c
LEFT JOIN public.loyalty_accounts la ON la.client_id = c.id AND la.shop_id = c.shop_id;

GRANT SELECT ON public.customer_360 TO authenticated;
GRANT SELECT ON public.customer_360 TO service_role;
