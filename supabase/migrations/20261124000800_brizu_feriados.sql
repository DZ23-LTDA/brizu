-- =============================================================================
-- BRIZU — FERIADOS NACIONAIS NA AGENDA
--
-- Em Funcionamento, a dona/o dono escolhe em quais feriados nacionais (BrasilAPI)
-- a loja fecha. Cada feriado fechado vira um bloqueio da LOJA INTEIRA em
-- barber_schedule_blocks (professional_id nulo) cobrindo o dia local, com
-- reason = 'feriado_nacional:AAAA-MM-DD'. Esse bloqueio já é respeitado pela
-- disponibilidade pública e pelas funções de reserva (hold_slot etc.).
--
-- Este índice impede o mesmo feriado fechado duas vezes na mesma loja (duas
-- abas, clique duplo): a função abaixo usa ON CONFLICT ... DO NOTHING nele.
-- =============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS barber_schedule_blocks_feriado_unico
  ON public.barber_schedule_blocks (shop_id, reason)
  WHERE professional_id IS NULL AND reason LIKE 'feriado\_nacional:%';


-- -----------------------------------------------------------------------------
-- Remarcação também respeita bloqueio da LOJA INTEIRA (professional_id nulo).
-- Antes só olhava o bloqueio do profissional: dava para remarcar para um feriado
-- fechado. (Revisão do Codex.) Corpo igual ao vigente, só muda o WHERE do bloqueio.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.reschedule_appointment(_appointment_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone)
 RETURNS TABLE(ok boolean, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _prof uuid;
  _shop uuid;
  _client uuid;
  _uid uuid := auth.uid();
BEGIN
  SELECT professional_id, shop_id, client_id
    INTO _prof, _shop, _client
    FROM public.appointments WHERE id = _appointment_id;
  IF _prof IS NULL THEN
    RETURN QUERY SELECT false, 'appointment_not_found'::text; RETURN;
  END IF;

  -- coalesce porque auth.role()/auth.uid() são NULL sem claims JWT e comparação
  -- com NULL nunca é TRUE.
  IF coalesce(auth.role(), '') = 'service_role' THEN
    NULL;                                        -- backend confiável
  ELSIF _uid IS NOT NULL AND public.is_shop_member(_shop, _uid) THEN
    NULL;                                        -- dono ou membro da loja
  ELSIF _uid IS NOT NULL AND _client IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.clients c
       WHERE c.id = _client
         AND (c.user_id = _uid OR c.auth_user_id = _uid)
  ) THEN
    NULL;                                        -- o próprio cliente
  ELSE
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;

  IF _starts_at IS NULL OR _ends_at IS NULL THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;
  IF _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, 'invalid_time'::text; RETURN;
  END IF;
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_prof::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
     WHERE (professional_id = _prof
            OR (professional_id IS NULL AND shop_id = _shop)) -- bloqueio da loja inteira (feriado)
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'blocked'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointments
     WHERE professional_id = _prof AND id <> _appointment_id
       AND status NOT IN ('canceled','no_show')
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;

  UPDATE public.appointments
     SET starts_at = _starts_at, ends_at = _ends_at, updated_at = now()
   WHERE id = _appointment_id;

  RETURN QUERY SELECT true, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, 'slot_taken'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, 'internal_error'::text;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reschedule_appointment_safe(_appointment_id uuid, _professional_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone)
 RETURNS TABLE(ok boolean, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _shop uuid;
  _cur_prof uuid;
  _is_service_role boolean := (current_setting('request.jwt.claims', true)::jsonb->>'role') = 'service_role';
BEGIN
  SELECT shop_id, professional_id INTO _shop, _cur_prof
    FROM public.appointments WHERE id = _appointment_id;
  IF _shop IS NULL THEN
    RETURN QUERY SELECT false, 'appointment_not_found'::text; RETURN;
  END IF;

  IF NOT _is_service_role AND NOT public.is_shop_member(_shop) THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;

  IF _starts_at IS NULL OR _ends_at IS NULL THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;
  IF _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, 'invalid_time'::text; RETURN;
  END IF;
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.professionals
    WHERE id = _professional_id AND shop_id = _shop AND COALESCE(active, true) = true
  ) THEN
    RETURN QUERY SELECT false, 'professional_invalid'::text; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_professional_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
     WHERE (professional_id = _professional_id
            OR (professional_id IS NULL AND shop_id = _shop)) -- bloqueio da loja inteira (feriado)
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'blocked'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointments
     WHERE professional_id = _professional_id
       AND id <> _appointment_id
       AND status NOT IN ('canceled','no_show')
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;

  UPDATE public.appointments
     SET professional_id = _professional_id,
         starts_at = _starts_at,
         ends_at   = _ends_at,
         updated_at = now()
   WHERE id = _appointment_id;

  RETURN QUERY SELECT true, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, 'slot_taken'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, 'internal_error'::text;
END;
$function$;

-- -----------------------------------------------------------------------------
-- Feriados nacionais do ano, calculados no banco (fonte de conferência da RPC,
-- para ela não depender só da validação no servidor). Mesma lista da BrasilAPI:
-- datas fixas + Carnaval (seg e ter), Sexta-feira Santa, Páscoa e Corpus Christi,
-- pela Páscoa (algoritmo de Meeus/Jones/Butcher). Consciência Negra desde 2024.
-- (Revisão do Codex.)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.brizu_feriados_nacionais(_ano integer)
  RETURNS SETOF date
  LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
  SET search_path TO 'pg_catalog'
AS $$
DECLARE
  a int := _ano % 19;
  b int := _ano / 100;
  c int := _ano % 100;
  d int := b / 4;
  e int := b % 4;
  f int := (b + 8) / 25;
  g int := (b - f + 1) / 3;
  h int := (19 * a + b - d - g + 15) % 30;
  i int := c / 4;
  k int := c % 4;
  l int := (32 + 2 * e + 2 * i - h - k) % 7;
  m int := (a + 11 * h + 22 * l) / 451;
  pascoa date;
BEGIN
  IF _ano IS NULL OR _ano NOT BETWEEN 2000 AND 2100 THEN
    RETURN;
  END IF;
  pascoa := make_date(_ano, (h + l - 7 * m + 114) / 31, ((h + l - 7 * m + 114) % 31) + 1);
  RETURN NEXT make_date(_ano, 1, 1);
  RETURN NEXT pascoa - 48;
  RETURN NEXT pascoa - 47;
  RETURN NEXT pascoa - 2;
  RETURN NEXT pascoa;
  RETURN NEXT make_date(_ano, 4, 21);
  RETURN NEXT make_date(_ano, 5, 1);
  RETURN NEXT pascoa + 60;
  RETURN NEXT make_date(_ano, 9, 7);
  RETURN NEXT make_date(_ano, 10, 12);
  RETURN NEXT make_date(_ano, 11, 2);
  RETURN NEXT make_date(_ano, 11, 15);
  IF _ano >= 2024 THEN
    RETURN NEXT make_date(_ano, 11, 20);
  END IF;
  RETURN NEXT make_date(_ano, 12, 25);
END;
$$;

-- -----------------------------------------------------------------------------
-- Fechar/reabrir feriados num passo só: uma transação, trava por loja.
-- SECURITY INVOKER: valem as políticas de barber_schedule_blocks (só a dona/o
-- dono escreve; dz23_write_gate). A trava ordena duas abas: a última chamada a
-- pegar a trava decide o estado final; nunca sobra estado parcial.
-- Ao FECHAR, pega também as travas por profissional que as funções de reserva e
-- remarcação usam (hashtextextended(prof) e 'booking-professional:'||prof): uma
-- reserva em andamento termina antes, e a seguinte já enxerga o bloqueio.
-- O intervalo tem de ser exatamente o dia local da marca, no fuso da loja, de
-- hoje em diante, no ano atual ou no próximo, e ser feriado nacional (Revisão do Codex).
-- _itens: [{ "reason": "feriado_nacional:AAAA-MM-DD", "title": "...",
--            "starts_at": "...", "ends_at": "..." }]  (starts/ends só ao fechar)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.brizu_definir_feriados_fechados(
  _shop_id uuid,
  _fechado boolean,
  _itens jsonb
) RETURNS integer
  LANGUAGE plpgsql
  SECURITY INVOKER
  SET search_path TO 'public', 'pg_temp'
AS $$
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
      PERFORM pg_advisory_xact_lock(hashtextextended(_prof::text, 0));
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
$$;

REVOKE ALL ON FUNCTION public.brizu_definir_feriados_fechados(uuid, boolean, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_definir_feriados_fechados(uuid, boolean, jsonb) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Profissional novo (ou mudado de loja) espera um fechamento de feriado em
-- andamento: pega a mesma trava da loja. Sem isso, um profissional criado no
-- meio do fechamento escaparia das travas por profissional e poderia receber
-- reserva no dia que acabou de fechar. (Revisão do Codex.)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.brizu_profissional_espera_feriados()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  IF NEW.shop_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('brizu_feriados:' || NEW.shop_id::text, 0));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_brizu_profissional_espera_feriados ON public.professionals;
CREATE TRIGGER trg_brizu_profissional_espera_feriados
  BEFORE INSERT OR UPDATE OF shop_id ON public.professionals
  FOR EACH ROW EXECUTE FUNCTION public.brizu_profissional_espera_feriados();
