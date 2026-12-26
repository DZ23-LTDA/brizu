-- Rollback da 20261124003010 (R52): recria professional_schedule_exceptions e
-- as funções dz23_upsert_professional_exception e
-- dz23_delete_professional_exception exatamente como o schema inicial
-- (20261124000000) as deixava: colunas, CHECKs, PK, UNIQUE, índice, FKs, RLS,
-- as duas políticas, os grants e o COMMENT. O app não usa nenhum deles: voltar
-- só reabre a escrita exposta que a 3010 fechou. As linhas exportadas antes da
-- 3010 (se o passo 30 do pré-voo achou alguma) voltam à mão, com a dona.
-- Depois: regerar scripts/cutover/reconciliar-acl-funcoes.sql e conferir.
BEGIN;

CREATE TABLE public.professional_schedule_exceptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    professional_id uuid NOT NULL,
    shop_id uuid NOT NULL,
    exception_date date NOT NULL,
    exception_type text NOT NULL,
    start_time time without time zone,
    end_time time without time zone,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT professional_schedule_exceptions_check CHECK (((exception_type = 'day_off'::text) OR ((start_time IS NOT NULL) AND (end_time IS NOT NULL) AND (end_time > start_time)))),
    CONSTRAINT professional_schedule_exceptions_exception_type_check CHECK ((exception_type = ANY (ARRAY['day_off'::text, 'custom_hours'::text])))
);

ALTER TABLE ONLY public.professional_schedule_exceptions
    ADD CONSTRAINT professional_schedule_excepti_professional_id_exception_dat_key UNIQUE (professional_id, exception_date);

ALTER TABLE ONLY public.professional_schedule_exceptions
    ADD CONSTRAINT professional_schedule_exceptions_pkey PRIMARY KEY (id);

CREATE INDEX professional_schedule_exceptions_shop_idx ON public.professional_schedule_exceptions USING btree (shop_id);

ALTER TABLE ONLY public.professional_schedule_exceptions
    ADD CONSTRAINT professional_schedule_exceptions_professional_id_fkey FOREIGN KEY (professional_id) REFERENCES public.professionals(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.professional_schedule_exceptions
    ADD CONSTRAINT professional_schedule_exceptions_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id) ON DELETE CASCADE;

ALTER TABLE public.professional_schedule_exceptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "pse: members read" ON public.professional_schedule_exceptions FOR SELECT USING (public.is_shop_member(shop_id, auth.uid()));

CREATE POLICY "pse: owner write" ON public.professional_schedule_exceptions USING (public.is_shop_owner(shop_id, auth.uid())) WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.professional_schedule_exceptions TO service_role;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.professional_schedule_exceptions TO authenticated;

CREATE FUNCTION public.dz23_delete_professional_exception(_shop_id uuid, _professional_id uuid, _exception_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE removed integer;
BEGIN
  IF NOT public.dz23_can_manage_beauty_schedule(_shop_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.professional_schedule_exceptions
  WHERE id = _exception_id AND shop_id = _shop_id AND professional_id = _professional_id;
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed = 1;
END;
$$;

CREATE FUNCTION public.dz23_upsert_professional_exception(_shop_id uuid, _professional_id uuid, _exception_date date, _exception_type text, _start_time time without time zone, _end_time time without time zone, _reason text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
declare inserted_id uuid;
begin
  if not public.dz23_can_manage_beauty_schedule(_shop_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.professionals professional
    where professional.id = _professional_id and professional.shop_id = _shop_id
  ) then
    raise sqlstate 'PT404' using message = 'professional_not_found';
  end if;
  if _exception_date is null or _exception_date < current_date
     or _exception_type not in ('day_off', 'custom_hours')
     or (_exception_type = 'custom_hours' and (
       _start_time is null
       or _end_time is null
       or _end_time <= _start_time
     )) then
    raise exception 'invalid_exception' using errcode = '22023';
  end if;

  insert into public.professional_schedule_exceptions (
    shop_id,
    professional_id,
    exception_date,
    exception_type,
    start_time,
    end_time,
    reason
  ) values (
    _shop_id,
    _professional_id,
    _exception_date,
    _exception_type,
    case when _exception_type = 'custom_hours' then _start_time end,
    case when _exception_type = 'custom_hours' then _end_time end,
    nullif(trim(_reason), '')
  )
  on conflict (professional_id, exception_date) do update set
    exception_type = excluded.exception_type,
    start_time = excluded.start_time,
    end_time = excluded.end_time,
    reason = excluded.reason,
    shop_id = excluded.shop_id
  returning id into inserted_id;
  return inserted_id;
end;
$$;

COMMENT ON FUNCTION public.dz23_upsert_professional_exception(_shop_id uuid, _professional_id uuid, _exception_date date, _exception_type text, _start_time time without time zone, _end_time time without time zone, _reason text) IS 'Creates or updates one tenant-scoped Beauty schedule exception. Missing or cross-shop professionals return HTTP 404.';

REVOKE ALL ON FUNCTION public.dz23_delete_professional_exception(_shop_id uuid, _professional_id uuid, _exception_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.dz23_delete_professional_exception(_shop_id uuid, _professional_id uuid, _exception_id uuid) TO service_role;
GRANT ALL ON FUNCTION public.dz23_delete_professional_exception(_shop_id uuid, _professional_id uuid, _exception_id uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.dz23_upsert_professional_exception(_shop_id uuid, _professional_id uuid, _exception_date date, _exception_type text, _start_time time without time zone, _end_time time without time zone, _reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.dz23_upsert_professional_exception(_shop_id uuid, _professional_id uuid, _exception_date date, _exception_type text, _start_time time without time zone, _end_time time without time zone, _reason text) TO authenticated;
GRANT ALL ON FUNCTION public.dz23_upsert_professional_exception(_shop_id uuid, _professional_id uuid, _exception_date date, _exception_type text, _start_time time without time zone, _end_time time without time zone, _reason text) TO service_role;

DO $prova$
BEGIN
  IF to_regclass('public.professional_schedule_exceptions') IS NULL
     OR to_regprocedure('public.dz23_delete_professional_exception(uuid, uuid, uuid)') IS NULL
     OR to_regprocedure('public.dz23_upsert_professional_exception(uuid, uuid, date, text, time without time zone, time without time zone, text)') IS NULL
     OR (SELECT count(*) FROM pg_policies WHERE tablename = 'professional_schedule_exceptions') <> 2
  THEN
    RAISE EXCEPTION 'rollback da 3010: professional_schedule_exceptions não voltou inteira';
  END IF;
END $prova$;

COMMIT;
