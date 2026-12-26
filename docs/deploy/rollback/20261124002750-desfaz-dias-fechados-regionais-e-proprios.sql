-- Desfaz 20261124002750 (fechar feriado nacional, regional ou "Outro dia
-- fechado" pela gestão). Primeiro o app (a versão em que só a dona fecha os
-- nacionais e sem as sugestões regionais), depois este SQL.
-- Volta a função dos nacionais exatamente como estava antes (só a dona, SECURITY
-- INVOKER, texto tirado do banco com pg_get_functiondef) e apaga a função nova e
-- os índices das marcas novas. Os dias já fechados ficam: os bloqueios
-- feriado_regional e dia_fechado continuam valendo na agenda (só não dá mais
-- para reabri-los pela tela; a dona apaga em Bloqueios de Agenda).
-- A versão sai do histórico de migrações (se a tabela existir), senão o pré-voo
-- acusaria conformidade falsa e um db push não reaplicaria a migração.
BEGIN;
CREATE OR REPLACE FUNCTION public.brizu_definir_feriados_fechados(_shop_id uuid, _fechado boolean, _itens jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _n integer := 0;
  _item jsonb;
  _tz text;
  _hoje date;
  _dia date;
  _prof uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_owner(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _fechado IS NULL OR jsonb_typeof(_itens) IS DISTINCT FROM 'array'
     OR jsonb_array_length(_itens) NOT BETWEEN 1 AND 40 THEN
    RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
  END IF;

  SELECT nullif(btrim(s.timezone), '') INTO _tz FROM public.shops s WHERE s.id = _shop_id;
  IF _tz IS NULL THEN
    RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
  END IF;
  BEGIN
    _hoje := (now() AT TIME ZONE _tz)::date; -- fuso inválido cai aqui (pg_timezone_names é lento)
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
  END;

  FOR _item IN SELECT value FROM jsonb_array_elements(_itens) LOOP
    IF coalesce(_item->>'reason', '') !~ '^feriado_nacional:\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
    END IF;
    BEGIN
      _dia := substr(_item->>'reason', length('feriado_nacional:') + 1)::date;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
    END;
    IF _dia < _hoje
       OR extract(year FROM _dia) NOT IN (extract(year FROM _hoje), extract(year FROM _hoje) + 1)
       OR _dia NOT IN (SELECT public.brizu_feriados_nacionais(extract(year FROM _dia)::int)) THEN
      RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
    END IF;
    IF _fechado THEN
      IF (_item->>'starts_at')::timestamptz IS DISTINCT FROM (_dia::timestamp AT TIME ZONE _tz)
         OR (_item->>'ends_at')::timestamptz IS DISTINCT FROM ((_dia + 1)::timestamp AT TIME ZONE _tz)
         OR length(coalesce(_item->>'title', '')) NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;

  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_feriados:' || _shop_id::text, 0));

  IF _fechado THEN
    -- Mesma ordem sempre (por id) e as duas chaves usadas pelas reservas. Todos os
    -- profissionais da loja (ativos ou não); profissional novo espera esta trava
    -- da loja (gatilho trg_brizu_profissional_espera_feriados abaixo).
    FOR _prof IN
      SELECT p.id FROM public.professionals p WHERE p.shop_id = _shop_id ORDER BY p.id
    LOOP
      -- a mesma chave de private.trava_profissional (esta função é SECURITY INVOKER)
    PERFORM pg_advisory_xact_lock(hashtextextended('booking-professional:' || _prof::text, 0));
    END LOOP;

    INSERT INTO public.barber_schedule_blocks
      (shop_id, professional_id, starts_at, ends_at, title, reason)
    SELECT _shop_id, NULL, (i->>'starts_at')::timestamptz, (i->>'ends_at')::timestamptz,
           i->>'title', i->>'reason'
      FROM jsonb_array_elements(_itens) AS i
    ON CONFLICT (shop_id, reason)
      WHERE professional_id IS NULL AND reason LIKE 'feriado\_nacional:%'
      DO NOTHING;
    GET DIAGNOSTICS _n = ROW_COUNT;
  ELSE
    DELETE FROM public.barber_schedule_blocks
     WHERE shop_id = _shop_id
       AND professional_id IS NULL
       AND reason IN (SELECT i->>'reason' FROM jsonb_array_elements(_itens) AS i);
    GET DIAGNOSTICS _n = ROW_COUNT;
  END IF;
  RETURN _n;
END;
$function$;

DROP FUNCTION IF EXISTS public.brizu_definir_dias_fechados(uuid, boolean, jsonb);
DROP INDEX IF EXISTS public.barber_schedule_blocks_feriado_regional_unico;
DROP INDEX IF EXISTS public.barber_schedule_blocks_dia_fechado_unico;
DO $historico$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002750';
  END IF;
END
$historico$;
COMMIT;
