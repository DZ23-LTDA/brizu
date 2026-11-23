ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS business_type text NOT NULL DEFAULT 'barbearia' CHECK (business_type IN ('barbearia','salao','estetica'));
CREATE INDEX IF NOT EXISTS idx_shops_business_type ON public.shops(business_type);
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS ai_voice_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS ai_voice_id text NOT NULL DEFAULT 'alloy';
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS ai_voice_provider text NOT NULL DEFAULT 'lovable';
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS review_request_sent_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_appointments_review_pending ON public.appointments(status, starts_at) WHERE status = 'completed' AND review_request_sent_at IS NULL;