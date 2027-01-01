-- Desfaz a 20261124003732: recria coluna, tabelas, funções e gatilhos. A coluna volta vazia.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL check_function_bodies = off;

ALTER TABLE public.shop_onboarding_state ADD COLUMN business_segments text[];
COMMENT ON COLUMN public.shop_onboarding_state.business_segments IS 'Business area preferences, never module entitlements. NULL = not configured; empty array = saved without suggestions.';

CREATE TABLE public.beauty_schedule_write_guard (
    shop_id uuid NOT NULL,
    writer_xid xid8 NOT NULL
);

ALTER TABLE ONLY public.beauty_schedule_write_guard
    ADD CONSTRAINT beauty_schedule_write_guard_pkey PRIMARY KEY (shop_id);

ALTER TABLE ONLY public.beauty_schedule_write_guard
    ADD CONSTRAINT beauty_schedule_write_guard_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id) ON DELETE CASCADE;

ALTER TABLE public.beauty_schedule_write_guard ENABLE ROW LEVEL SECURITY;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.beauty_schedule_write_guard TO authenticated;

REVOKE ALL PRIVILEGES ON TABLE public.beauty_schedule_write_guard FROM PUBLIC, anon, authenticated;

CREATE TABLE public.beauty_services_write_guard (
    shop_id uuid NOT NULL,
    writer_xid xid8 NOT NULL
);

ALTER TABLE ONLY public.beauty_services_write_guard
    ADD CONSTRAINT beauty_services_write_guard_pkey PRIMARY KEY (shop_id);

ALTER TABLE ONLY public.beauty_services_write_guard
    ADD CONSTRAINT beauty_services_write_guard_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id) ON DELETE CASCADE;

ALTER TABLE public.beauty_services_write_guard ENABLE ROW LEVEL SECURITY;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.beauty_services_write_guard TO authenticated;

REVOKE ALL PRIVILEGES ON TABLE public.beauty_services_write_guard FROM PUBLIC, anon, authenticated;

CREATE TABLE public.beauty_team_write_guard (
    shop_id uuid NOT NULL,
    writer_xid xid8 NOT NULL
);

ALTER TABLE ONLY public.beauty_team_write_guard
    ADD CONSTRAINT beauty_team_write_guard_pkey PRIMARY KEY (shop_id);

ALTER TABLE ONLY public.beauty_team_write_guard
    ADD CONSTRAINT beauty_team_write_guard_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id) ON DELETE CASCADE;

ALTER TABLE public.beauty_team_write_guard ENABLE ROW LEVEL SECURITY;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.beauty_team_write_guard TO authenticated;

REVOKE ALL PRIVILEGES ON TABLE public.beauty_team_write_guard FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.latest_beauty_team_writer(_shop_id uuid) RETURNS xid8
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE result xid8;
BEGIN
  SELECT writer_xid INTO result FROM public.beauty_team_write_guard WHERE shop_id=_shop_id;
  RETURN result;
END;
$$;

REVOKE EXECUTE ON ROUTINE public.latest_beauty_team_writer(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.latest_beauty_services_writer(_shop_id uuid) RETURNS xid8
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE result xid8;
BEGIN
  SELECT writer_xid INTO result FROM public.beauty_services_write_guard WHERE shop_id=_shop_id;
  RETURN result;
END;
$$;

REVOKE EXECUTE ON ROUTINE public.latest_beauty_services_writer(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.latest_beauty_schedule_writer(_shop_id uuid) RETURNS xid8
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE result xid8;
BEGIN
  SELECT writer_xid INTO result FROM public.beauty_schedule_write_guard WHERE shop_id=_shop_id;
  RETURN result;
END;
$$;

REVOKE EXECUTE ON ROUTINE public.latest_beauty_schedule_writer(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.validate_beauty_business_segments() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  changed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    changed := NEW.business_segments IS NOT NULL;
  ELSE
    changed := NEW.business_segments IS DISTINCT FROM OLD.business_segments
      OR (NEW.shop_id IS DISTINCT FROM OLD.shop_id AND NEW.business_segments IS NOT NULL);
  END IF;
  IF NOT changed THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.shop_id IS DISTINCT FROM OLD.shop_id
     AND OLD.business_segments IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.shops s WHERE s.id = OLD.shop_id
         AND s.owner_id = auth.uid() AND s.business_type IN ('salao', 'estetica')
     ) THEN
    RAISE EXCEPTION 'Business area preference write forbidden' USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.shops s
    WHERE s.id = NEW.shop_id AND s.owner_id = auth.uid()
      AND s.business_type IN ('salao', 'estetica')
  ) THEN
    RAISE EXCEPTION 'Business area preference write forbidden' USING ERRCODE = '42501';
  END IF;

  IF NEW.business_segments IS NOT NULL THEN
    IF cardinality(NEW.business_segments) > 12
       OR coalesce(array_ndims(NEW.business_segments), 1) <> 1
       OR coalesce(array_lower(NEW.business_segments, 1), 1) <> 1 THEN
      RAISE EXCEPTION 'Invalid business areas' USING ERRCODE = '23514';
    END IF;
    IF array_position(NEW.business_segments, NULL) IS NOT NULL
       OR NOT NEW.business_segments <@ ARRAY[
         'HAIR','AESTHETICS','NAILS','LASHES','BROWS','MAKEUP','WAXING',
         'SPA','MASSAGE','MICROPIGMENTATION','PODOLOGY','TANNING'
       ]::text[]
       OR cardinality(NEW.business_segments) <> (
         SELECT count(DISTINCT segment) FROM unnest(NEW.business_segments) AS segment
       ) THEN
      RAISE EXCEPTION 'Invalid business areas' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON ROUTINE public.validate_beauty_business_segments() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON ROUTINE public.validate_beauty_business_segments() TO service_role;

CREATE FUNCTION private.protect_beauty_onboarding_completion() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'INSERT'
     AND NEW.business_type IN ('salao', 'estetica')
     AND NEW.onboarding_completed_at IS NOT NULL
     AND current_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    RAISE EXCEPTION 'onboarding completion is server managed' USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE'
     AND (OLD.business_type IN ('salao', 'estetica') OR NEW.business_type IN ('salao', 'estetica'))
     AND NEW.onboarding_completed_at IS DISTINCT FROM OLD.onboarding_completed_at
     AND current_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    RAISE EXCEPTION 'onboarding completion is server managed' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.protect_beauty_onboarding_completion() FROM PUBLIC;

CREATE FUNCTION public.validate_beauty_team_snapshot() RETURNS trigger
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  old_shop uuid;
  new_shop uuid;
  tenant uuid;
  previous_writer xid8;
  command_snapshot pg_snapshot := pg_current_snapshot();
  own_writer xid8 := pg_current_xact_id_if_assigned();
BEGIN
  IF TG_OP <> 'INSERT' THEN old_shop := OLD.shop_id; END IF;
  IF TG_OP <> 'DELETE' THEN new_shop := NEW.shop_id; END IF;
  FOR tenant IN SELECT DISTINCT value FROM unnest(ARRAY[old_shop,new_shop]) AS value
    WHERE value IS NOT NULL ORDER BY value
  LOOP
    previous_writer := public.latest_beauty_team_writer(tenant);
    IF previous_writer IS NOT NULL AND previous_writer IS DISTINCT FROM own_writer
      AND NOT pg_visible_in_snapshot(previous_writer,command_snapshot) THEN
      RAISE EXCEPTION 'Team changed during this operation; retry' USING ERRCODE='40001';
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON ROUTINE public.validate_beauty_team_snapshot() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.validate_beauty_services_snapshot() RETURNS trigger
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  old_shop uuid; new_shop uuid; tenant uuid; previous_writer xid8;
  command_snapshot pg_snapshot := pg_current_snapshot();
  own_writer xid8 := pg_current_xact_id_if_assigned();
BEGIN
  IF TG_OP <> 'INSERT' THEN old_shop := OLD.shop_id; END IF;
  IF TG_OP <> 'DELETE' THEN new_shop := NEW.shop_id; END IF;
  FOR tenant IN SELECT DISTINCT value FROM unnest(ARRAY[old_shop,new_shop]) AS value
    WHERE value IS NOT NULL ORDER BY value
  LOOP
    previous_writer := public.latest_beauty_services_writer(tenant);
    IF previous_writer IS NOT NULL AND previous_writer IS DISTINCT FROM own_writer
      AND NOT pg_visible_in_snapshot(previous_writer,command_snapshot) THEN
      RAISE EXCEPTION 'Services changed during this operation; retry' USING ERRCODE='40001';
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON ROUTINE public.validate_beauty_services_snapshot() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.validate_beauty_schedule_snapshot() RETURNS trigger
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  old_shop uuid; new_shop uuid; tenant uuid; previous_writer xid8;
  command_snapshot pg_snapshot := pg_current_snapshot();
  own_writer xid8 := pg_current_xact_id_if_assigned();
BEGIN
  IF TG_TABLE_NAME='shops' THEN
    IF NEW.business_hours IS NOT DISTINCT FROM OLD.business_hours
       AND NEW.timezone IS NOT DISTINCT FROM OLD.timezone THEN RETURN NEW; END IF;
    old_shop:=OLD.id; new_shop:=NEW.id;
  ELSE
    IF TG_OP<>'INSERT' THEN old_shop:=OLD.shop_id; END IF;
    IF TG_OP<>'DELETE' THEN new_shop:=NEW.shop_id; END IF;
  END IF;
  FOR tenant IN SELECT DISTINCT value FROM unnest(ARRAY[old_shop,new_shop]) value
    WHERE value IS NOT NULL ORDER BY value
  LOOP
    IF NOT EXISTS(SELECT 1 FROM public.shops WHERE id=tenant AND business_type IN ('salao','estetica')) THEN
      CONTINUE;
    END IF;
    previous_writer:=public.latest_beauty_schedule_writer(tenant);
    IF previous_writer IS NOT NULL AND previous_writer IS DISTINCT FROM own_writer
      AND NOT pg_visible_in_snapshot(previous_writer,command_snapshot) THEN
      RAISE EXCEPTION 'Schedule changed during this operation; retry' USING ERRCODE='40001';
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON ROUTINE public.validate_beauty_schedule_snapshot() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mark_beauty_team_write() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE old_shop uuid; new_shop uuid; tenant uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN old_shop := OLD.shop_id; END IF;
  IF TG_OP <> 'DELETE' THEN new_shop := NEW.shop_id; END IF;
  FOR tenant IN SELECT DISTINCT value FROM unnest(ARRAY[old_shop,new_shop]) AS value
    WHERE value IS NOT NULL ORDER BY value
  LOOP
    IF EXISTS(SELECT 1 FROM public.shops WHERE id=tenant AND business_type IN ('salao','estetica')) THEN
      INSERT INTO public.beauty_team_write_guard(shop_id,writer_xid)
        VALUES(tenant,pg_current_xact_id())
        ON CONFLICT(shop_id) DO UPDATE SET writer_xid=excluded.writer_xid;
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON ROUTINE public.mark_beauty_team_write() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mark_beauty_services_write() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE old_shop uuid; new_shop uuid; tenant uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN old_shop := OLD.shop_id; END IF;
  IF TG_OP <> 'DELETE' THEN new_shop := NEW.shop_id; END IF;
  FOR tenant IN SELECT DISTINCT value FROM unnest(ARRAY[old_shop,new_shop]) AS value
    WHERE value IS NOT NULL ORDER BY value
  LOOP
    IF EXISTS (SELECT 1 FROM public.shops WHERE id=tenant AND business_type IN ('salao','estetica')) THEN
      INSERT INTO public.beauty_services_write_guard(shop_id,writer_xid)
        VALUES(tenant,pg_current_xact_id())
        ON CONFLICT(shop_id) DO UPDATE SET writer_xid=excluded.writer_xid;
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON ROUTINE public.mark_beauty_services_write() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.lock_beauty_team_write() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  old_shop uuid;
  new_shop uuid;
  tenant uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN old_shop := OLD.shop_id; END IF;
  IF TG_OP <> 'DELETE' THEN new_shop := NEW.shop_id; END IF;
  FOR tenant IN SELECT DISTINCT value FROM unnest(ARRAY[old_shop,new_shop]) AS value
    WHERE value IS NOT NULL ORDER BY value
  LOOP
    IF EXISTS (SELECT 1 FROM public.shops WHERE id=tenant AND business_type IN ('salao','estetica')) THEN
      -- A legacy statement already has its row snapshot. Waiting here could
      -- apply that stale selection after a concurrent whole-team save commits.
      IF NOT pg_try_advisory_xact_lock(hashtextextended('beauty-team:' || tenant::text,0)) THEN
        RAISE EXCEPTION 'Team is being changed; retry the operation' USING ERRCODE='55P03';
      END IF;
    END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON ROUTINE public.lock_beauty_team_write() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON ROUTINE public.lock_beauty_team_write() TO service_role;

CREATE FUNCTION public.lock_beauty_services_write() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE old_shop uuid; new_shop uuid; tenant uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN old_shop := OLD.shop_id; END IF;
  IF TG_OP <> 'DELETE' THEN new_shop := NEW.shop_id; END IF;
  FOR tenant IN SELECT DISTINCT value FROM unnest(ARRAY[old_shop,new_shop]) AS value
    WHERE value IS NOT NULL ORDER BY value
  LOOP
    IF EXISTS (SELECT 1 FROM public.shops WHERE id=tenant AND business_type IN ('salao','estetica'))
      AND NOT pg_try_advisory_xact_lock(hashtextextended('beauty-services:' || tenant::text,0)) THEN
      RAISE EXCEPTION 'Services are being changed; retry the operation' USING ERRCODE='55P03';
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON ROUTINE public.lock_beauty_services_write() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON ROUTINE public.lock_beauty_services_write() TO service_role;

CREATE FUNCTION public.guard_beauty_schedule_write() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE old_shop uuid; new_shop uuid; tenant uuid;
BEGIN
  IF TG_TABLE_NAME='shops' THEN
    IF NEW.business_hours IS NOT DISTINCT FROM OLD.business_hours
      AND NEW.timezone IS NOT DISTINCT FROM OLD.timezone THEN RETURN NEW; END IF;
    old_shop:=OLD.id; new_shop:=NEW.id;
  ELSE
    IF TG_OP<>'INSERT' THEN old_shop:=OLD.shop_id; END IF;
    IF TG_OP<>'DELETE' THEN new_shop:=NEW.shop_id; END IF;
  END IF;
  FOR tenant IN SELECT DISTINCT value FROM unnest(ARRAY[old_shop,new_shop]) value
    WHERE value IS NOT NULL ORDER BY value
  LOOP
    IF EXISTS(SELECT 1 FROM public.shops WHERE id=tenant AND business_type IN ('salao','estetica')) THEN
      IF TG_ARGV[0]='lock' THEN
        IF NOT pg_try_advisory_xact_lock(hashtextextended('beauty-schedule:'||tenant::text,0)) THEN
          RAISE EXCEPTION 'Schedule is being changed; retry' USING ERRCODE='55P03';
        END IF;
      ELSE
        INSERT INTO public.beauty_schedule_write_guard(shop_id,writer_xid)
          VALUES(tenant,pg_current_xact_id()) ON CONFLICT(shop_id)
          DO UPDATE SET writer_xid=excluded.writer_xid;
      END IF;
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON ROUTINE public.guard_beauty_schedule_write() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER beauty_schedule_10_lock BEFORE INSERT OR DELETE OR UPDATE ON public.business_hours FOR EACH ROW EXECUTE FUNCTION public.guard_beauty_schedule_write('lock');

CREATE TRIGGER beauty_schedule_10_lock BEFORE UPDATE OF business_hours, timezone ON public.shops FOR EACH ROW EXECUTE FUNCTION public.guard_beauty_schedule_write('lock');

CREATE TRIGGER beauty_schedule_20_snapshot BEFORE INSERT OR DELETE OR UPDATE ON public.business_hours FOR EACH ROW EXECUTE FUNCTION public.validate_beauty_schedule_snapshot();

CREATE TRIGGER beauty_schedule_20_snapshot BEFORE UPDATE OF business_hours, timezone ON public.shops FOR EACH ROW EXECUTE FUNCTION public.validate_beauty_schedule_snapshot();

CREATE TRIGGER beauty_schedule_30_mark BEFORE INSERT OR DELETE OR UPDATE ON public.business_hours FOR EACH ROW EXECUTE FUNCTION public.guard_beauty_schedule_write('mark');

CREATE TRIGGER beauty_schedule_30_mark BEFORE UPDATE OF business_hours, timezone ON public.shops FOR EACH ROW EXECUTE FUNCTION public.guard_beauty_schedule_write('mark');

CREATE TRIGGER beauty_services_10_lock BEFORE INSERT OR DELETE OR UPDATE ON public.services FOR EACH ROW EXECUTE FUNCTION public.lock_beauty_services_write();

CREATE TRIGGER beauty_services_20_snapshot BEFORE INSERT OR DELETE OR UPDATE ON public.services FOR EACH ROW EXECUTE FUNCTION public.validate_beauty_services_snapshot();

CREATE TRIGGER beauty_services_30_mark BEFORE INSERT OR DELETE OR UPDATE ON public.services FOR EACH ROW EXECUTE FUNCTION public.mark_beauty_services_write();

CREATE TRIGGER beauty_team_10_lock BEFORE INSERT OR DELETE OR UPDATE ON public.professional_services FOR EACH ROW EXECUTE FUNCTION public.lock_beauty_team_write();

CREATE TRIGGER beauty_team_10_lock BEFORE INSERT OR DELETE OR UPDATE ON public.professionals FOR EACH ROW EXECUTE FUNCTION public.lock_beauty_team_write();

CREATE TRIGGER beauty_team_20_snapshot BEFORE INSERT OR DELETE OR UPDATE ON public.professional_services FOR EACH ROW EXECUTE FUNCTION public.validate_beauty_team_snapshot();

CREATE TRIGGER beauty_team_20_snapshot BEFORE INSERT OR DELETE OR UPDATE ON public.professionals FOR EACH ROW EXECUTE FUNCTION public.validate_beauty_team_snapshot();

CREATE TRIGGER beauty_team_30_mark BEFORE INSERT OR DELETE OR UPDATE ON public.professional_services FOR EACH ROW EXECUTE FUNCTION public.mark_beauty_team_write();

CREATE TRIGGER beauty_team_30_mark BEFORE INSERT OR DELETE OR UPDATE ON public.professionals FOR EACH ROW EXECUTE FUNCTION public.mark_beauty_team_write();

CREATE TRIGGER protect_beauty_onboarding_completion BEFORE INSERT OR UPDATE OF onboarding_completed_at ON public.shops FOR EACH ROW EXECUTE FUNCTION private.protect_beauty_onboarding_completion();

CREATE TRIGGER validate_beauty_business_segments BEFORE INSERT OR UPDATE ON public.shop_onboarding_state FOR EACH ROW EXECUTE FUNCTION public.validate_beauty_business_segments();

NOTIFY pgrst, 'reload schema';
COMMIT;
