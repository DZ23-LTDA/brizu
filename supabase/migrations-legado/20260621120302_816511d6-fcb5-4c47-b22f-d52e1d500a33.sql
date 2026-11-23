
ALTER TABLE public.shop_reviews
  ADD COLUMN IF NOT EXISTS customer_reply TEXT,
  ADD COLUMN IF NOT EXISTS customer_replied_at TIMESTAMPTZ;

DROP POLICY IF EXISTS "Reviewer can reply" ON public.shop_reviews;
CREATE POLICY "Reviewer can reply" ON public.shop_reviews
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS public.review_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id UUID NOT NULL REFERENCES public.shop_reviews(id) ON DELETE CASCADE,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','email')),
  status TEXT NOT NULL CHECK (status IN ('sent','skipped','failed')),
  reason TEXT,
  recipient TEXT,
  payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS review_notifications_review_idx ON public.review_notifications(review_id);
CREATE INDEX IF NOT EXISTS review_notifications_shop_idx ON public.review_notifications(shop_id, created_at DESC);

GRANT SELECT ON public.review_notifications TO authenticated;
GRANT ALL ON public.review_notifications TO service_role;

ALTER TABLE public.review_notifications ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Shop members read notifications" ON public.review_notifications
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));
