CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
  key TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL DEFAULT now(),
  count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT ALL ON public.rate_limit_buckets TO service_role;
ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.rate_limit_check(
  _key TEXT,
  _limit INTEGER,
  _window_seconds INTEGER
) RETURNS TABLE (allowed BOOLEAN, current_count INTEGER, retry_after INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_row public.rate_limit_buckets%ROWTYPE;
  v_new_count INTEGER;
  v_new_start TIMESTAMPTZ;
BEGIN
  INSERT INTO public.rate_limit_buckets(key, window_start, count, updated_at)
    VALUES (_key, v_now, 1, v_now)
  ON CONFLICT (key) DO UPDATE
    SET count = CASE
        WHEN public.rate_limit_buckets.window_start < v_now - make_interval(secs => _window_seconds) THEN 1
        ELSE public.rate_limit_buckets.count + 1
      END,
      window_start = CASE
        WHEN public.rate_limit_buckets.window_start < v_now - make_interval(secs => _window_seconds) THEN v_now
        ELSE public.rate_limit_buckets.window_start
      END,
      updated_at = v_now
    RETURNING * INTO v_row;

  v_new_count := v_row.count;
  v_new_start := v_row.window_start;

  allowed := v_new_count <= _limit;
  current_count := v_new_count;
  retry_after := GREATEST(
    0,
    _window_seconds - EXTRACT(EPOCH FROM (v_now - v_new_start))::INTEGER
  );
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.rate_limit_check(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rate_limit_check(TEXT, INTEGER, INTEGER) TO service_role;

CREATE TABLE IF NOT EXISTS public.error_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope text NOT NULL,
  message text NOT NULL,
  stack text,
  context jsonb,
  shop_id uuid,
  user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT ALL ON public.error_logs TO service_role;
GRANT SELECT ON public.error_logs TO authenticated;

ALTER TABLE public.error_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "error_logs admin read" ON public.error_logs;
CREATE POLICY "error_logs admin read"
  ON public.error_logs
  FOR SELECT
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role));

CREATE INDEX IF NOT EXISTS idx_error_logs_scope_created ON public.error_logs(scope, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_error_logs_shop ON public.error_logs(shop_id, created_at DESC) WHERE shop_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_error_logs_created ON public.error_logs (created_at DESC);

CREATE OR REPLACE FUNCTION public.my_professional_records()
RETURNS TABLE (id uuid, shop_id uuid, active boolean, name text, specialty text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.id, p.shop_id, p.active, p.name, p.specialty
  FROM public.professionals p
  WHERE p.user_id = auth.uid();
$$;

REVOKE ALL ON FUNCTION public.my_professional_records() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.my_professional_records() TO authenticated;

REVOKE SELECT (user_id) ON public.professionals FROM authenticated;
REVOKE SELECT (user_id) ON public.professionals FROM anon;

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS cashback_pct NUMERIC(5,2) NOT NULL DEFAULT 2.00;

COMMENT ON COLUMN public.shops.cashback_pct IS
  'Percentual de cashback creditado automaticamente ao cliente por serviço concluído. Ex: 2.00 = 2%.';

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS payment_methods text[] NOT NULL DEFAULT ARRAY['pix']::text[];

COMMENT ON COLUMN public.shops.payment_methods IS
  'Formas de pagamento aceitas pela loja, ex: dinheiro, cartao_credito, cartao_debito, pix.';

CREATE OR REPLACE FUNCTION public.on_appointment_completed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _points int;
  _cat_id uuid;
  _prof_pct numeric;
  _svc_pct numeric;
  _pct numeric;
  _commission numeric;
  _cashback_pct numeric;
  _cashback_cents int;
BEGIN
  IF NEW.status = 'completed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'completed') THEN
    IF NEW.client_id IS NOT NULL AND NEW.price IS NOT NULL AND NEW.price > 0 THEN
      _points := GREATEST(1, floor(NEW.price)::int);
      SELECT cashback_pct INTO _cashback_pct FROM public.shops WHERE id = NEW.shop_id;
      _cashback_cents := ROUND((NEW.price * 100) * (COALESCE(_cashback_pct, 0) / 100.0))::int;
      INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, cashback_delta_cents, reason, appointment_id)
      VALUES (NEW.shop_id, NEW.client_id, 'earn_points', _points, COALESCE(_cashback_cents, 0), 'Atendimento concluído', NEW.id);
    END IF;
    IF NEW.price IS NOT NULL AND NEW.price > 0 THEN
      SELECT id INTO _cat_id FROM public.finance_categories WHERE shop_id = NEW.shop_id AND kind = 'income' AND lower(name) = 'serviços' LIMIT 1;
      IF _cat_id IS NULL THEN
        INSERT INTO public.finance_categories (shop_id, name, kind, color) VALUES (NEW.shop_id, 'Serviços', 'income', '#10b981')
          ON CONFLICT (shop_id, name, kind) DO UPDATE SET active = true RETURNING id INTO _cat_id;
      END IF;
      INSERT INTO public.finance_entries (shop_id, category_id, kind, amount_cents, description, entry_date, appointment_id)
      VALUES (NEW.shop_id, _cat_id, 'income', (NEW.price * 100)::int, 'Atendimento concluído', NEW.starts_at::date, NEW.id);
    END IF;
    IF NEW.professional_id IS NOT NULL AND NEW.price IS NOT NULL AND NEW.price > 0 THEN
      SELECT commission_pct INTO _prof_pct FROM public.professionals WHERE id = NEW.professional_id;
      IF NEW.service_id IS NOT NULL THEN
        SELECT commission_pct INTO _svc_pct FROM public.services WHERE id = NEW.service_id;
      END IF;
      _pct := COALESCE(_svc_pct, _prof_pct);
      IF _pct IS NOT NULL AND _pct > 0 THEN
        _commission := round((NEW.price * _pct / 100.0)::numeric, 2);
        INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status)
        VALUES (NEW.shop_id, NEW.professional_id, NEW.id, _commission, 'pending') ON CONFLICT DO NOTHING;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE VIEW public.marketplace_shops
WITH (security_invoker = on)
AS
SELECT id, slug, name, business_type, logo_url, cover_url, primary_color, branding,
       address, city, state, zip, latitude, longitude, phone,
       whatsapp_instance_name, whatsapp_status,
       instagram_url, facebook_url, tiktok_url, website_url,
       public_domain, business_hours, marketplace_premium,
       created_at, updated_at, amenities, payment_methods
  FROM public.shops
 WHERE marketplace_visible = true AND plan_status = 'active'::text;

GRANT SELECT (
  id, slug, name, business_type, logo_url, cover_url, primary_color, branding,
  address, city, state, zip, latitude, longitude, phone,
  whatsapp_instance_name, whatsapp_status,
  instagram_url, facebook_url, tiktok_url, website_url,
  public_domain, business_hours, marketplace_premium,
  created_at, updated_at, amenities, payment_methods,
  marketplace_visible, plan_status
) ON public.shops TO anon;

GRANT SELECT ON public.marketplace_shops TO anon, authenticated;

DROP POLICY IF EXISTS "Shops: public marketplace read" ON public.shops;
CREATE POLICY "Shops: public marketplace read"
ON public.shops
FOR SELECT
TO anon, authenticated
USING (marketplace_visible = true AND plan_status = 'active');