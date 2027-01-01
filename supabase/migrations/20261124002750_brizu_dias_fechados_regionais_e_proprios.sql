-- Fechar a loja num feriado nacional, da cidade ou do estado, ou num dia
-- escolhido pela gestão ("Outro dia fechado"). Fatia 3 do
-- G0-feriados-estaduais-e-municipais; decisão do orquestrador (16/12): os três
-- passam a ser da GESTÃO (antes os nacionais eram só da dona); a recepção só lê.
--
-- Como os nacionais (20261124000800): cada dia fechado é um bloqueio da LOJA
-- INTEIRA em barber_schedule_blocks (professional_id nulo) cobrindo o dia local,
-- que a disponibilidade e as reservas já respeitam. Marcas no reason:
--   feriado_nacional:AAAA-MM-DD  (já existia; BrasilAPI + brizu_feriados_nacionais)
--   feriado_regional:AAAA-MM-DD  (nova; sugestão do conjunto feriados-brasil)
--   dia_fechado:AAAA-MM-DD       (nova; dia escolhido à mão, com nome)
--
-- public.brizu_definir_dias_fechados(loja, fechado, itens): só a GESTÃO da loja
-- (is_shop_manager: dona, membro owner, admin, gerente), com a loja aceitando
-- escrita (fora do modo de leitura). A RLS de barber_schedule_blocks só deixa a
-- dona escrever, então a função é SECURITY DEFINER e confere tudo ela mesma:
--   - feriado nacional: a data tem de estar em brizu_feriados_nacionais;
--   - feriado regional: a data tem de estar em brizu_feriados_regionais para o
--     município da loja (municipal) ou a UF dele (estadual);
--   - dia fechado: qualquer data, com nome de 1 a 100 caracteres;
--   - só datas de hoje em diante, no ano atual ou no próximo (fuso da loja);
--   - o bloqueio cobre exatamente o dia local da loja.
-- Um dia, um fechamento: fechar um dia já fechado por outra marca (ou mandar
-- duas marcas para o mesmo dia) recusa com day_already_closed, sob a trava.
-- Reabrir apaga só bloqueios da loja inteira com essas três marcas, nos dias
-- pedidos (nunca um bloqueio de profissional ou da agenda Google). Mesma trava
-- por loja e por profissional das reservas; um item inválido recusa tudo.
-- public.brizu_definir_feriados_fechados (a dos nacionais, que o app chamava)
-- vira um embrulho da nova, só para marcas feriado_nacional.
--
-- Rollback: docs/deploy/rollback/20261124002750-desfaz-dias-fechados-regionais-e-proprios.sql
-- Prova: tests/sql/dias-fechados-regionais-e-proprios.sql (pela API, por papel).

BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS barber_schedule_blocks_feriado_regional_unico
  ON public.barber_schedule_blocks (shop_id, reason)
  WHERE professional_id IS NULL AND reason LIKE 'feriado\_regional:%';
CREATE UNIQUE INDEX IF NOT EXISTS barber_schedule_blocks_dia_fechado_unico
  ON public.barber_schedule_blocks (shop_id, reason)
  WHERE professional_id IS NULL AND reason LIKE 'dia\_fechado:%';

CREATE OR REPLACE FUNCTION public.brizu_definir_dias_fechados(_shop_id uuid, _fechado boolean, _itens jsonb)
  RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog'
AS $$
DECLARE
  _n integer := 0;
  _item jsonb;
  _tz text;
  _hoje date;
  _dia date;
  _marca text;
  _prof uuid;
  _codigo integer;
  _uf text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_manager(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT private.brizu_loja_aceita_escrita(_shop_id) THEN
    RAISE EXCEPTION 'shop_read_only' USING ERRCODE = '42501';
  END IF;
  IF _fechado IS NULL OR jsonb_typeof(_itens) IS DISTINCT FROM 'array'
     OR jsonb_array_length(_itens) NOT BETWEEN 1 AND 40 THEN
    RAISE EXCEPTION 'invalid_closed_days' USING ERRCODE = '22023';
  END IF;

  SELECT nullif(btrim(s.timezone), ''), s.codigo_ibge, m.uf
    INTO _tz, _codigo, _uf
    FROM public.shops s
    LEFT JOIN public.brizu_municipios m ON m.codigo_ibge = s.codigo_ibge
   WHERE s.id = _shop_id;
  IF _tz IS NULL THEN
    RAISE EXCEPTION 'invalid_closed_days' USING ERRCODE = '22023';
  END IF;
  BEGIN
    _hoje := (now() AT TIME ZONE _tz)::date;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'invalid_closed_days' USING ERRCODE = '22023';
  END;

  FOR _item IN SELECT value FROM jsonb_array_elements(_itens) LOOP
    _marca := coalesce(_item ->> 'reason', '');
    IF _marca !~ '^(feriado_nacional|feriado_regional|dia_fechado):\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'invalid_closed_days' USING ERRCODE = '22023';
    END IF;
    BEGIN
      _dia := split_part(_marca, ':', 2)::date;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'invalid_closed_days' USING ERRCODE = '22023';
    END;
    IF _dia < _hoje
       OR extract(year FROM _dia) NOT IN (extract(year FROM _hoje), extract(year FROM _hoje) + 1) THEN
      RAISE EXCEPTION 'invalid_closed_days' USING ERRCODE = '22023';
    END IF;
    IF _fechado AND _marca LIKE 'feriado\_nacional:%'
       AND NOT EXISTS (SELECT 1 FROM public.brizu_feriados_nacionais(extract(year FROM _dia)::int) AS n(dia)
                        WHERE n.dia = _dia) THEN
      RAISE EXCEPTION 'invalid_closed_days' USING ERRCODE = '22023';
    END IF;
    IF _fechado AND _marca LIKE 'feriado\_regional:%' AND (
         _codigo IS NULL
         OR NOT EXISTS (
           SELECT 1 FROM public.brizu_feriados_regionais f
            WHERE f.data = _dia
              AND ((f.tipo = 'municipal' AND f.codigo_ibge = _codigo)
                   OR (f.tipo = 'estadual' AND f.uf = _uf)))) THEN
      RAISE EXCEPTION 'invalid_closed_days' USING ERRCODE = '22023';
    END IF;
    IF _fechado THEN
      IF (_item ->> 'starts_at')::timestamptz IS DISTINCT FROM (_dia::timestamp AT TIME ZONE _tz)
         OR (_item ->> 'ends_at')::timestamptz IS DISTINCT FROM ((_dia + 1)::timestamp AT TIME ZONE _tz)
         OR length(btrim(coalesce(_item ->> 'title', ''))) NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'invalid_closed_days' USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;

  -- a mesma trava por loja dos nacionais e as das reservas, sempre na mesma ordem
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_feriados:' || _shop_id::text, 0));

  IF _fechado THEN
    FOR _prof IN
      SELECT p.id FROM public.professionals p WHERE p.shop_id = _shop_id ORDER BY p.id
    LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('booking-professional:' || _prof::text, 0));
    END LOOP;

    -- um dia, um fechamento: já sob a trava da loja, recusa se o dia já está
    -- fechado por OUTRA marca (nacional, regional ou dia fechado). A mesma marca
    -- repetida segue idempotente (ON CONFLICT abaixo).
    IF EXISTS (
      SELECT 1
        FROM jsonb_array_elements(_itens) AS i
        JOIN public.barber_schedule_blocks b
          ON b.shop_id = _shop_id
         AND b.professional_id IS NULL
         AND b.reason IN ('feriado_nacional:' || split_part(i ->> 'reason', ':', 2),
                          'feriado_regional:' || split_part(i ->> 'reason', ':', 2),
                          'dia_fechado:' || split_part(i ->> 'reason', ':', 2))
         AND b.reason <> i ->> 'reason'
    ) OR (SELECT count(DISTINCT split_part(i ->> 'reason', ':', 2)) <> count(DISTINCT i ->> 'reason')
            FROM jsonb_array_elements(_itens) AS i) THEN
      RAISE EXCEPTION 'day_already_closed' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.barber_schedule_blocks
      (shop_id, professional_id, starts_at, ends_at, title, reason)
    SELECT _shop_id, NULL, (i ->> 'starts_at')::timestamptz, (i ->> 'ends_at')::timestamptz,
           btrim(i ->> 'title'), i ->> 'reason'
      FROM jsonb_array_elements(_itens) AS i
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS _n = ROW_COUNT;
  ELSE
    DELETE FROM public.barber_schedule_blocks b
     WHERE b.shop_id = _shop_id
       AND b.professional_id IS NULL
       AND (b.reason LIKE 'feriado\_nacional:%' OR b.reason LIKE 'feriado\_regional:%'
            OR b.reason LIKE 'dia\_fechado:%')
       AND b.reason IN (SELECT i ->> 'reason' FROM jsonb_array_elements(_itens) AS i);
    GET DIAGNOSTICS _n = ROW_COUNT;
  END IF;
  RETURN _n;
END;
$$;

ALTER FUNCTION public.brizu_definir_dias_fechados(uuid, boolean, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_definir_dias_fechados(uuid, boolean, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_definir_dias_fechados(uuid, boolean, jsonb)
  TO authenticated, service_role;

-- a dos nacionais (o app e os roteiros antigos chamavam esta): só marcas
-- feriado_nacional, mesma regra da nova (gestão, loja aceitando escrita)
CREATE OR REPLACE FUNCTION public.brizu_definir_feriados_fechados(_shop_id uuid, _fechado boolean, _itens jsonb)
  RETURNS integer
  LANGUAGE plpgsql
  SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF jsonb_typeof(_itens) IS DISTINCT FROM 'array'
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(_itens) AS i
                 WHERE coalesce(i ->> 'reason', '') NOT LIKE 'feriado\_nacional:%') THEN
    RAISE EXCEPTION 'invalid_holidays' USING ERRCODE = '22023';
  END IF;
  RETURN public.brizu_definir_dias_fechados(_shop_id, _fechado, _itens);
END;
$$;

COMMIT;
