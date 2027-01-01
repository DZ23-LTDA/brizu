-- Desfaz a 20261124003090: recria read_beauty_onboarding_schedule, read_beauty_onboarding_services e
-- read_beauty_onboarding_team, como eram na migração inicial, com os mesmos GRANTs. Depois, regere a ACL do corte
-- (scripts/cutover/reconciliar-acl-funcoes.sql). ORDEM: desfaça ESTA antes da 003070 e da 003050: as sync_* que
-- elas recriam chamam estas leituras.
BEGIN;

CREATE FUNCTION public.read_beauty_onboarding_schedule(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS(SELECT 1 FROM public.shops
    WHERE id=_shop_id AND owner_id=auth.uid() AND business_type IN ('salao','estetica')) THEN
    RAISE EXCEPTION 'Schedule access forbidden' USING ERRCODE='42501';
  END IF;
  WITH hours AS MATERIALIZED (SELECT h.* FROM public.business_hours h WHERE h.shop_id=_shop_id),
  shop AS MATERIALIZED (SELECT business_hours,timezone FROM public.shops WHERE id=_shop_id)
  SELECT jsonb_build_object(
    'revision',md5(jsonb_build_object(
      'rows',coalesce((SELECT jsonb_agg(to_jsonb(h) ORDER BY weekday) FROM hours h),'[]'::jsonb),
      'mirror',(SELECT business_hours FROM shop),'timezone',(SELECT timezone FROM shop))::text),
    'days',coalesce((SELECT jsonb_agg(jsonb_build_object('weekday',weekday,'closed',closed,
      'opens_at',to_char(opens_at,'HH24:MI'),'closes_at',to_char(closes_at,'HH24:MI'),
      'break_start',to_char(break_start,'HH24:MI'),'break_end',to_char(break_end,'HH24:MI')) ORDER BY weekday) FROM hours),'[]'::jsonb),
    'public_hours',(SELECT business_hours FROM shop),'timezone',(SELECT timezone FROM shop)
  ) INTO result;
  RETURN result;
END;
$$;


CREATE FUNCTION public.read_beauty_onboarding_services(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.shops WHERE id=_shop_id AND owner_id=auth.uid()
      AND business_type IN ('salao','estetica')
  ) THEN RAISE EXCEPTION 'Services access forbidden' USING ERRCODE='42501'; END IF;

  WITH catalog AS MATERIALIZED (
    SELECT s.* FROM public.services s WHERE s.shop_id=_shop_id
  )
  SELECT jsonb_build_object(
    'revision',md5(coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]'::jsonb)::text),
    'services',coalesce(jsonb_agg(jsonb_build_object(
      'id',s.id,'name',s.name,'category',s.category,
      'duration_minutes',s.duration_minutes,
      'price_cents',round(s.price*100)::bigint,
      'active',s.active,'public_visible',s.public_visible,
      'buffer_minutes',s.buffer_minutes,
      'row_revision',md5(to_jsonb(s)::text)
    ) ORDER BY s.id),'[]'::jsonb)
  ) INTO result FROM catalog s;
  RETURN result;
END;
$$;


CREATE FUNCTION public.read_beauty_onboarding_team(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.shops WHERE id=_shop_id AND owner_id=auth.uid()
      AND business_type IN ('salao','estetica')
  ) THEN RAISE EXCEPTION 'Team access forbidden' USING ERRCODE='42501'; END IF;

  WITH people AS MATERIALIZED (
    SELECT p.* FROM public.professionals p WHERE p.shop_id=_shop_id
  ), links AS MATERIALIZED (
    SELECT ps.* FROM public.professional_services ps WHERE ps.shop_id=_shop_id
  )
  SELECT jsonb_build_object(
    'revision', md5(jsonb_build_object(
      'people',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM people p),'[]'::jsonb),
      'links',coalesce((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.professional_id,l.service_id) FROM links l),'[]'::jsonb)
    )::text),
    'professionals',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'id',p.id,'name',p.name,'user_id',p.user_id,
      'service_ids',coalesce((SELECT jsonb_agg(l.service_id ORDER BY l.service_id) FROM links l WHERE l.professional_id=p.id),'[]'::jsonb)
    ) ORDER BY p.id) FROM people p),'[]'::jsonb)
  ) INTO result;
  RETURN result;
END;
$$;


REVOKE ALL ON FUNCTION public.read_beauty_onboarding_schedule(_shop_id uuid) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.read_beauty_onboarding_schedule(_shop_id uuid) TO service_role;
GRANT ALL ON FUNCTION public.read_beauty_onboarding_schedule(_shop_id uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.read_beauty_onboarding_services(_shop_id uuid) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.read_beauty_onboarding_services(_shop_id uuid) TO service_role;
GRANT ALL ON FUNCTION public.read_beauty_onboarding_services(_shop_id uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.read_beauty_onboarding_team(_shop_id uuid) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.read_beauty_onboarding_team(_shop_id uuid) TO service_role;
GRANT ALL ON FUNCTION public.read_beauty_onboarding_team(_shop_id uuid) TO authenticated;

COMMIT;
