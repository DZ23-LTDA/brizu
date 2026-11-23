-- Keep helper functions deterministic and independent from caller-controlled schemas.
-- This migration intentionally changes only function configuration and ACLs.
-- It fails closed when the restored baseline is missing either required function.

BEGIN;

ALTER FUNCTION public.dz23_coupon_discount(text, numeric, integer)
  SET search_path TO pg_catalog, pg_temp;

ALTER FUNCTION public.dz23_vertical_for_business_type(text)
  SET search_path TO pg_catalog, pg_temp;

REVOKE ALL ON FUNCTION public.dz23_coupon_discount(text, numeric, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_vertical_for_business_type(text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.dz23_coupon_discount(text, numeric, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.dz23_vertical_for_business_type(text)
  TO service_role;

COMMIT;
