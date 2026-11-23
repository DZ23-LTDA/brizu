
ALTER TABLE public.service_packages
  ADD COLUMN IF NOT EXISTS total_sessions INT NOT NULL DEFAULT 1;
COMMENT ON COLUMN public.service_packages.total_sessions IS 'Quantidade de sessões/usos inclusos no pacote (ex: 4 cortes).';

CREATE TABLE IF NOT EXISTS public.client_packages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  package_id UUID NOT NULL REFERENCES public.service_packages(id),
  total_sessions INT NOT NULL,
  sessions_used INT NOT NULL DEFAULT 0,
  purchased_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired','depleted','canceled')),
  price_paid_cents INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT client_packages_sessions_valid CHECK (sessions_used >= 0 AND sessions_used <= total_sessions)
);

CREATE INDEX IF NOT EXISTS client_packages_shop_client_idx ON public.client_packages(shop_id, client_id);
CREATE INDEX IF NOT EXISTS client_packages_status_idx ON public.client_packages(status);

GRANT SELECT, INSERT, UPDATE ON public.client_packages TO authenticated;
GRANT ALL ON public.client_packages TO service_role;

ALTER TABLE public.client_packages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ClientPkg: members read" ON public.client_packages;
CREATE POLICY "ClientPkg: members read" ON public.client_packages FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));

DROP POLICY IF EXISTS "ClientPkg: members write" ON public.client_packages;
CREATE POLICY "ClientPkg: members write" ON public.client_packages FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid())) WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

DROP TRIGGER IF EXISTS trg_client_packages_uat ON public.client_packages;
CREATE TRIGGER trg_client_packages_uat BEFORE UPDATE ON public.client_packages
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.consume_package_session(_client_package_id uuid)
RETURNS TABLE(ok boolean, sessions_left int, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE _row public.client_packages%ROWTYPE;
BEGIN
  SELECT * INTO _row FROM public.client_packages WHERE id = _client_package_id FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT false, 0, 'not_found'::text; RETURN; END IF;
  IF _row.status <> 'active' THEN RETURN QUERY SELECT false, 0, 'not_active'::text; RETURN; END IF;
  IF _row.expires_at IS NOT NULL AND _row.expires_at < now() THEN
    UPDATE public.client_packages SET status = 'expired' WHERE id = _client_package_id;
    RETURN QUERY SELECT false, 0, 'expired'::text; RETURN;
  END IF;
  IF _row.sessions_used >= _row.total_sessions THEN
    UPDATE public.client_packages SET status = 'depleted' WHERE id = _client_package_id AND status = 'active';
    RETURN QUERY SELECT false, 0, 'depleted'::text; RETURN;
  END IF;
  UPDATE public.client_packages
    SET sessions_used = sessions_used + 1,
        status = CASE WHEN sessions_used + 1 >= total_sessions THEN 'depleted' ELSE status END
    WHERE id = _client_package_id;
  RETURN QUERY SELECT true, (_row.total_sessions - _row.sessions_used - 1), NULL::text;
END;
$fn$;

GRANT EXECUTE ON FUNCTION public.consume_package_session(uuid) TO authenticated, service_role;
