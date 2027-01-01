-- F1 da onda 3 do R62, parte do banco: preço e duração por profissional, e "a partir de".
--
-- 1) professional_services.price e .duration_minutes: vazio = o valor do serviço. A autoridade da reserva pública
--    (dz23_validate_public_booking, def. vigente 20261124003035) e a escolha de "qualquer profissional"
--    (book_appointment_any_professional_admin, 20261124002320) passam a usar o do profissional quando existe; o
--    agendamento com pacote (brizu_agendar_com_pacote, 20261124002370) usa a duração dele.
-- 2) services.preco_tipo: 'fixo' (padrão, o comportamento de hoje), 'a_partir_de' ou 'a_combinar'.
-- 3) appointments.preco_a_confirmar: nasce verdadeiro, por gatilho, no serviço que não é 'fixo'. Quem insere em
--    appointments não muda. Enquanto está a confirmar, o atendimento não conclui (a receita, a comissão e os pontos
--    saem do preço) e o preço não muda por fora: o desconto de fidelidade espera o valor final. Pacote ou prêmio que
--    zera o preço encerra a pendência (não há o que cobrar). "A combinar" nasce com preço zero.
-- 4) brizu_confirmar_preco_do_atendimento: a equipe fixa o valor final; fica no histórico (evento 'preco').
-- 5) list_public_booking_prices: preço e duração de cada profissional por serviço, para a página de agendamento.
--
-- 6) a vitrine (dz23_public_projection.barber_catalog_profiles, def. vigente 20261124003150) anuncia "a partir de".
--
-- Nada muda para a loja que não usa: colunas vazias e preco_tipo 'fixo'.
-- Rollback: docs/deploy/rollback/20261124003200-desfaz-preco-por-profissional.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1) valores próprios do profissional
ALTER TABLE public.professional_services
  ADD COLUMN price numeric,
  ADD COLUMN duration_minutes integer,
  ADD CONSTRAINT professional_services_price_check CHECK (price >= 0 AND price < 1000000),
  ADD CONSTRAINT professional_services_duration_minutes_check CHECK (duration_minutes BETWEEN 1 AND 1440);
COMMENT ON COLUMN public.professional_services.price IS 'Preço deste profissional neste serviço; vazio = o do serviço.';
COMMENT ON COLUMN public.professional_services.duration_minutes IS 'Duração deste profissional neste serviço, em minutos; vazio = a do serviço.';

-- 2) como o preço do serviço é anunciado
ALTER TABLE public.services
  ADD COLUMN preco_tipo text NOT NULL DEFAULT 'fixo',
  ADD CONSTRAINT services_preco_tipo_check CHECK (preco_tipo IN ('fixo', 'a_partir_de', 'a_combinar'));
COMMENT ON COLUMN public.services.preco_tipo IS 'fixo; a_partir_de (price é o mínimo anunciado); a_combinar (sem valor; ele sai no atendimento).';

-- "a combinar" não guarda valor, nem no serviço nem no profissional: um valor esquecido ali seria cobrado online
-- (cobranca-cliente.server.ts cobra sobre o preço do atendimento) sem nunca ter sido anunciado
CREATE FUNCTION private.brizu_a_combinar_sem_valor() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _tipo text;
BEGIN
  IF TG_TABLE_NAME = 'services' THEN
    IF NEW.preco_tipo = 'a_combinar' THEN
      NEW.price := 0;
      UPDATE public.professional_services SET price = NULL WHERE service_id = NEW.id AND price IS NOT NULL;
    END IF;
  ELSIF NEW.price IS NOT NULL THEN
    -- trava o serviço e só então olha o tipo: filtrar o tipo na própria consulta leria a versão antiga, sem esperar
    -- quem o está mudando. O app grava por INSERT ... ON CONFLICT, que passa aqui antes de travar o vínculo (a mesma
    -- ordem de quem muda o serviço); um UPDATE direto já tem o vínculo travado, então recusa na hora em vez de
    -- esperar e cair em impasse
    IF TG_OP = 'UPDATE' THEN
      SELECT sv.preco_tipo INTO _tipo FROM public.services AS sv WHERE sv.id = NEW.service_id FOR SHARE NOWAIT;
    ELSE
      SELECT sv.preco_tipo INTO _tipo FROM public.services AS sv WHERE sv.id = NEW.service_id FOR SHARE;
    END IF;
    IF _tipo = 'a_combinar' THEN
      NEW.price := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_a_combinar_sem_valor() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER brizu_a_combinar_sem_valor
  BEFORE INSERT OR UPDATE OF price, preco_tipo ON public.services
  FOR EACH ROW EXECUTE FUNCTION private.brizu_a_combinar_sem_valor();
CREATE TRIGGER brizu_a_combinar_sem_valor
  BEFORE INSERT OR UPDATE OF price, service_id ON public.professional_services
  FOR EACH ROW EXECUTE FUNCTION private.brizu_a_combinar_sem_valor();

-- 3) atendimento com o valor final ainda em aberto
ALTER TABLE public.appointments ADD COLUMN preco_a_confirmar boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.appointments.preco_a_confirmar IS 'O valor final ainda não foi fixado pela equipe (serviço a partir de ou a combinar). Impede concluir.';

-- a marca só muda pelas rotinas do banco: anon e authenticated têm só SELECT em appointments (a prova confere)
CREATE FUNCTION private.brizu_preco_a_confirmar() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _tipo text;
  _base numeric;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.service_id IS NULL OR NEW.status NOT IN ('pending', 'confirmed') THEN
      RETURN NEW;
    END IF;
    SELECT sv.preco_tipo, coalesce(ps.price, sv.price)
      INTO _tipo, _base
      FROM public.services AS sv
      LEFT JOIN public.professional_services AS ps
        ON ps.service_id = sv.id AND ps.professional_id = NEW.professional_id AND ps.shop_id = sv.shop_id
     WHERE sv.id = NEW.service_id AND sv.shop_id = NEW.shop_id;
    -- gravado por zero num serviço com valor: já nasceu pago (sessão de pacote)
    NEW.preco_a_confirmar := coalesce(_tipo, 'fixo') <> 'fixo'
      AND NOT (coalesce(NEW.price, 0) = 0 AND coalesce(_base, 0) > 0);
    -- "a combinar" não anuncia valor: o que uma repetição copiou do atendimento anterior não vale para este
    IF _tipo = 'a_combinar' THEN
      NEW.price := 0;
    END IF;
    RETURN NEW;
  END IF;

  IF NOT OLD.preco_a_confirmar THEN
    RETURN NEW;
  END IF;
  -- prêmio ou pacote que zera o preço: não há valor a confirmar
  IF NEW.price = 0 AND OLD.price > 0 THEN
    NEW.preco_a_confirmar := false;
  END IF;
  IF NEW.preco_a_confirmar
     AND (NEW.price IS DISTINCT FROM OLD.price
          OR (NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed')) THEN
    RAISE EXCEPTION 'preco_a_confirmar';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_preco_a_confirmar() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER brizu_preco_a_confirmar
  BEFORE INSERT OR UPDATE OF price, status, preco_a_confirmar ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION private.brizu_preco_a_confirmar();

-- atendimento ligado a um pacote já está pago. No "a combinar" o preço zero não distingue isso, e sem este gatilho ele
-- nunca concluiria. Vale para os dois caminhos que ligam: a equipe (brizu_agendar_com_pacote) e a Sofia
-- (sofia_reservar_por_mensagem)
CREATE FUNCTION private.brizu_pacote_ja_pagou() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.appointments SET preco_a_confirmar = false
   WHERE id = NEW.appointment_id AND shop_id = NEW.shop_id AND preco_a_confirmar;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_pacote_ja_pagou() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER brizu_pacote_ja_pagou
  AFTER INSERT ON public.appointment_status_history
  FOR EACH ROW WHEN (NEW.evento = 'pacote')
  EXECUTE FUNCTION private.brizu_pacote_ja_pagou();

-- 4) a equipe fixa o valor final
ALTER TABLE public.appointment_status_history DROP CONSTRAINT appointment_status_history_evento_check;
ALTER TABLE public.appointment_status_history
  ADD CONSTRAINT appointment_status_history_evento_check
  CHECK (evento IN ('status', 'checkin', 'horario', 'recorrencia', 'pacote', 'pacote_estorno',
                    'desfazer_chegada', 'preco'));

CREATE FUNCTION public.brizu_confirmar_preco_do_atendimento(_appointment_id uuid, _preco numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _apt record;
  _final numeric := round(_preco, 2);
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  -- NaN é maior que todo número: cai no teto
  IF _appointment_id IS NULL OR _final IS NULL OR _final < 0 OR _final >= 1000000 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;

  -- autoriza sem trava (quem não tem acesso não trava a linha de ninguém): a operação da agenda e o profissional
  -- do próprio atendimento, os mesmos que concluem
  SELECT a.shop_id INTO _shop FROM public.appointments a WHERE a.id = _appointment_id;
  IF _shop IS NULL OR NOT (public.brizu_operador_da_agenda(_shop, _uid)
                           OR public.brizu_profissional_do_atendimento(_appointment_id, _uid)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;

  SELECT a.shop_id, a.service_id, a.status, a.price, a.preco_a_confirmar, a.payment_hold_until
    INTO _apt
    FROM public.appointments a WHERE a.id = _appointment_id FOR UPDATE;
  -- de novo com a linha travada: papel, loja ou profissional podem ter mudado durante a espera
  IF NOT FOUND OR _apt.shop_id IS DISTINCT FROM _shop
     OR NOT (public.brizu_operador_da_agenda(_shop, _uid)
             OR public.brizu_profissional_do_atendimento(_appointment_id, _uid)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  IF NOT _apt.preco_a_confirmar THEN
    -- repetição do mesmo comando (duplo clique) não é erro; outro valor é
    IF _apt.price = _final THEN
      RETURN jsonb_build_object('ok', true, 'preco', _apt.price, 'idempotente', true);
    END IF;
    RETURN jsonb_build_object('ok', false, 'code', 'PRECO_JA_CONFIRMADO', 'preco', _apt.price);
  END IF;
  IF _apt.status NOT IN ('pending', 'confirmed') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ESTADO_INVALIDO', 'status', _apt.status::text);
  END IF;
  -- o cliente está pagando online o valor anunciado: mudar agora invalidaria o pagamento
  IF _apt.payment_hold_until IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PAGAMENTO_EM_ANDAMENTO');
  END IF;
  -- o final não fica abaixo do anunciado (o "a partir de" deste atendimento; "a combinar" nasce com zero)
  IF _final < coalesce(_apt.price, 0) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ABAIXO_DO_ANUNCIADO', 'preco', _apt.price);
  END IF;

  UPDATE public.appointments
     SET price = _final, preco_a_confirmar = false
   WHERE id = _appointment_id;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_appointment_id, _shop, 'preco', _apt.status, _apt.status, _uid, 'equipe', NULL,
     jsonb_build_object('de', _apt.price, 'para', _final));

  RETURN jsonb_build_object('ok', true, 'preco', _final, 'idempotente', false);
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_confirmar_preco_do_atendimento(uuid, numeric) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_confirmar_preco_do_atendimento(uuid, numeric) TO authenticated;

-- a comanda do atendimento só abre com o valor final fixado (igual à 20261124003148, com esta recusa)
CREATE OR REPLACE FUNCTION public.brizu_abrir_comanda_do_atendimento(_shop_id uuid, _appointment_id uuid)
    RETURNS TABLE(ok boolean, comanda_id uuid, situacao text, reason text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  a public.appointments%ROWTYPE;
  v_comanda uuid;
  v_situacao text;
  v_servico text;
  v_preco integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_staff(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT public.dz23_can_write(_shop_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop_is_read_only';
  END IF;

  -- a trava do atendimento serializa dois cliques e a conclusão
  SELECT ap.* INTO a
    FROM public.appointments AS ap
   WHERE ap.id = _appointment_id AND ap.shop_id = _shop_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::text, 'atendimento_nao_encontrado'::text;
    RETURN;
  END IF;

  SELECT c.id, c.status INTO v_comanda, v_situacao
    FROM public.comandas AS c
   WHERE c.appointment_id = a.id AND c.status <> 'canceled';
  IF FOUND THEN
    RETURN QUERY SELECT true, v_comanda, CASE v_situacao WHEN 'closed' THEN 'ja_fechada' ELSE 'ja_aberta' END, NULL::text;
    RETURN;
  END IF;

  IF a.status IN ('canceled', 'no_show') THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::text, 'atendimento_sem_cobranca'::text;
    RETURN;
  END IF;

  -- o item nasce com o preço do atendimento: sem o valor final, a comanda cobraria o anunciado
  IF a.preco_a_confirmar THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::text, 'preco_a_confirmar'::text;
    RETURN;
  END IF;

  INSERT INTO public.comandas (shop_id, appointment_id, client_id, professional_id, opened_by)
  VALUES (_shop_id, a.id, a.client_id, a.professional_id, auth.uid())
  RETURNING id INTO v_comanda;

  -- o preço combinado no agendamento, não o do catálogo. Preço zero (pacote, cortesia) não vira
  -- item: não há serviço a cobrar
  v_preco := round(a.price * 100)::integer;
  IF v_preco > 0 THEN
    SELECT s.name INTO v_servico FROM public.services AS s WHERE s.id = a.service_id;
    INSERT INTO public.comanda_items
      (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
    VALUES (v_comanda, _shop_id, 'service', a.service_id, coalesce(v_servico, 'Serviço'), v_preco, 1, v_preco);
  END IF;

  RETURN QUERY SELECT true, v_comanda, 'nova'::text, NULL::text;
END;
$$;

-- 5) o que a página de agendamento mostra: as mesmas condições de list_public_booking_professionals
CREATE FUNCTION public.list_public_booking_prices(_shop_id uuid)
RETURNS TABLE(service_id uuid, professional_id uuid, price numeric, duration_minutes integer, preco_tipo text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT sv.id, p.id, coalesce(ps.price, sv.price), coalesce(ps.duration_minutes, sv.duration_minutes), sv.preco_tipo
  FROM public.professional_services ps
  JOIN public.professionals p ON p.id = ps.professional_id AND p.shop_id = ps.shop_id
  JOIN public.services sv ON sv.id = ps.service_id AND sv.shop_id = ps.shop_id
  JOIN public.shops sh ON sh.id = ps.shop_id
  WHERE ps.shop_id = _shop_id
    AND p.active = true
    AND sv.active = true
    AND sv.public_visible = true
    AND sh.marketplace_visible = true
    AND sh.plan_status = 'active'
    AND sh.bookings_enabled = true
  ORDER BY sv.id, p.id;
$$;
REVOKE ALL ON FUNCTION public.list_public_booking_prices(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_public_booking_prices(uuid) TO anon, authenticated, service_role;

-- a autoridade da reserva pública: igual à 20261124003035, com o valor do profissional
CREATE OR REPLACE FUNCTION public.dz23_validate_public_booking(_shop_id uuid, _professional_id uuid, _service_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone)
 RETURNS TABLE(reason text, authoritative_price numeric, authoritative_duration_minutes integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  _timezone text;
  _service record;
  _vinculo record;
  _duracao integer;
  _hours record;
  _local_start timestamp without time zone;
  _local_end timestamp without time zone;
  _open_local timestamp without time zone;
  _close_local timestamp without time zone;
  _break_start_local timestamp without time zone;
  _break_end_local timestamp without time zone;
  _weekday smallint;
BEGIN
  SELECT sh.timezone
  INTO _timezone
  FROM public.shops sh
  WHERE sh.id = _shop_id
    AND sh.marketplace_visible = true
    AND sh.plan_status = 'active'
    AND sh.bookings_enabled = true
  FOR KEY SHARE;

  IF NOT FOUND OR NOT public.dz23_shop_ready_for_booking(_shop_id) THEN
    RETURN QUERY SELECT 'shop_not_ready_for_booking'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  IF _timezone IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_timezone_names tz WHERE tz.name = _timezone
  ) THEN
    RETURN QUERY SELECT 'shop_timezone_invalid'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  SELECT sv.price, sv.duration_minutes
  INTO _service
  FROM public.services sv
  WHERE sv.id = _service_id
    AND sv.shop_id = _shop_id
    AND sv.active = true
    AND sv.public_visible = true
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'service_not_found'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  PERFORM 1
  FROM public.professionals p
  WHERE p.id = _professional_id
    AND p.shop_id = _shop_id
    AND p.active = true
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'professional_required'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  -- 3200: preço e duração próprios do profissional; vazio = o do serviço
  SELECT ps.price, ps.duration_minutes
  INTO _vinculo
  FROM public.professional_services ps
  WHERE ps.shop_id = _shop_id
    AND ps.professional_id = _professional_id
    AND ps.service_id = _service_id
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'professional_service_mismatch'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  _duracao := coalesce(_vinculo.duration_minutes, _service.duration_minutes);

  IF _starts_at IS NULL OR _ends_at IS NULL
     OR _starts_at <= now() OR _ends_at <= _starts_at
     OR _starts_at > now() + interval '90 days' THEN
    RETURN QUERY SELECT 'invalid_window'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  -- Compare the exact instant: rounding minutes accepts +/-29 seconds of
  -- client-controlled duration and violates the authoritative service window.
  IF _ends_at IS DISTINCT FROM (_starts_at + make_interval(mins => _duracao)) THEN
    RETURN QUERY SELECT 'duration_mismatch'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  _local_start := _starts_at AT TIME ZONE _timezone;
  _local_end := _ends_at AT TIME ZONE _timezone;
  _weekday := extract(dow FROM _local_start)::smallint;

  SELECT bh.opens_at, bh.closes_at, bh.break_start, bh.break_end, bh.closed
  INTO _hours
  FROM public.business_hours bh
  WHERE bh.shop_id = _shop_id AND bh.weekday = _weekday
  FOR KEY SHARE;

  -- F20 (3035): abertura igual ao fechamento (em minutos, fora 00:00) é SEM expediente, como no motor
  IF NOT FOUND OR _hours.closed OR _hours.opens_at IS NULL OR _hours.closes_at IS NULL
     OR (floor(extract(epoch FROM _hours.closes_at) / 60) = floor(extract(epoch FROM _hours.opens_at) / 60)
         AND floor(extract(epoch FROM _hours.closes_at) / 60) <> 0) THEN
    RETURN QUERY SELECT 'outside_business_hours'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  _open_local := date_trunc('day', _local_start) + _hours.opens_at;
  _close_local := date_trunc('day', _local_start) + _hours.closes_at;
  IF _hours.closes_at <= _hours.opens_at THEN
    _close_local := _close_local + interval '1 day';
  END IF;

  IF _local_start < _open_local OR _local_end > _close_local THEN
    RETURN QUERY SELECT 'outside_business_hours'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  IF _hours.break_start IS NOT NULL AND _hours.break_end IS NOT NULL THEN
    _break_start_local := date_trunc('day', _local_start) + _hours.break_start;
    IF _hours.break_start < _hours.opens_at THEN
      _break_start_local := _break_start_local + interval '1 day';
    END IF;
    _break_end_local := date_trunc('day', _local_start) + _hours.break_end;
    IF _hours.break_end <= _hours.break_start OR _hours.break_end < _hours.opens_at THEN
      _break_end_local := _break_end_local + interval '1 day';
    END IF;
    IF _local_start < _break_end_local AND _local_end > _break_start_local THEN
      RETURN QUERY SELECT 'outside_business_hours'::text, NULL::numeric, NULL::integer;
      RETURN;
    END IF;
  END IF;

  RETURN QUERY SELECT NULL::text, coalesce(_vinculo.price, _service.price), _duracao;
END;
$function$;

-- "qualquer profissional" (Sofia): igual à 20261124002320, com o valor de quem ficar com o atendimento
CREATE OR REPLACE FUNCTION public.book_appointment_any_professional_admin(_shop_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _price numeric, _notes text DEFAULT NULL::text)
 RETURNS TABLE(ok boolean, appointment_id uuid, professional_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _pro record; _res record; _algum_reservado boolean := false; _algum_google boolean := false;
BEGIN

-- DZ23 TENANT AUTHZ (migration 232) --
IF coalesce(auth.role(), '') <> 'service_role'
   AND NOT (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid())) THEN
  RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'forbidden'::text; RETURN;
END IF;
 -- o MESMO cliente com pagamento online em andamento nesse horário (com
  -- qualquer profissional): não marca outro profissional por cima, senão ele
  -- fica com dois atendimentos no mesmo horário quando o pagamento concluir
  -- (auditoria DeepSeek da 20261124002315)
  -- (horário inválido segue para a validação de sempre, na função de dentro)
  IF _starts_at IS NOT NULL AND _ends_at IS NOT NULL AND _ends_at > _starts_at THEN
    IF EXISTS (
      SELECT 1 FROM public.appointment_holds h
       WHERE h.shop_id = _shop_id
         AND h.client_id = _client_id
         AND h.expires_at > clock_timestamp()
         AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
    ) THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'horario_reservado_pagamento'::text; RETURN;
    END IF;
  END IF;
 FOR _pro IN
    -- 3200: cada candidato entra com o preço e a duração DELE no serviço; vazio = o que veio no pedido
    SELECT p.id, coalesce(ps.price, _price) AS price,
           coalesce(_starts_at + make_interval(mins => ps.duration_minutes), _ends_at) AS ends_at
    FROM public.professionals p
    LEFT JOIN public.professional_services ps
      ON ps.professional_id = p.id AND ps.service_id = _service_id AND ps.shop_id = p.shop_id
    WHERE p.shop_id = _shop_id AND p.active = true
    ORDER BY random()
  LOOP
    -- um bloco por candidato: na recusa ele é desfeito e a trava do
    -- profissional sai junto (uma trava de profissional por vez, sem ciclo)
    BEGIN
      SELECT * INTO _res FROM public.book_appointment_admin(
        _shop_id, _pro.id, _service_id, _client_id, _starts_at, _pro.ends_at, _pro.price, _notes
      );
      IF _res.ok THEN
        RETURN QUERY SELECT true, _res.appointment_id, _pro.id, NULL::text; RETURN;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'P0B15';
    EXCEPTION WHEN SQLSTATE 'P0B15' THEN
      NULL;
    END;
    -- horário com reserva de pagamento viva (20261124002310) neste
    -- profissional: tenta o próximo, como no ocupado
    IF _res.error NOT IN ('slot_taken','blocked','horario_reservado_pagamento','conflito_google') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, _res.error; RETURN;
    END IF;
    _algum_reservado := _algum_reservado OR coalesce(_res.error, '') = 'horario_reservado_pagamento';
    -- conflito com a agenda do Google (20261124002320): tenta o próximo; a
    -- versão "qualquer profissional" não confirma por cima do Google
    _algum_google := _algum_google OR coalesce(_res.error, '') = 'conflito_google';
  END LOOP;
  -- ninguém aceitou: se algum recusou por reserva de pagamento viva, a equipe
  -- fica sabendo disso (e não só "ocupado")
  IF _algum_reservado THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'horario_reservado_pagamento'::text; RETURN;
  END IF;
  IF _algum_google THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'conflito_google'::text; RETURN;
  END IF;
  RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
END; $function$;

-- agendar com pacote: igual à 20261124002370, com a duração do profissional
CREATE OR REPLACE FUNCTION public.brizu_agendar_com_pacote(_shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _client_package_id uuid, _confirmar_google boolean DEFAULT false, _confirmar_expediente boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _pac record;
  _res record;
  _restantes integer;
  _duracao integer;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _shop_id IS NULL OR _professional_id IS NULL OR _service_id IS NULL OR _client_id IS NULL
     OR _starts_at IS NULL OR _ends_at IS NULL OR _client_package_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;
  -- quem pode agendar nesta agenda: a MESMA regra do agendamento rápido
  -- (book_appointment_admin_authorized): dona, owner/admin/manager/reception, ou o
  -- profissional só na própria agenda. Antes, vínculo com a loja: o super_admin da
  -- plataforma passa no escopo, mas a reserva da equipe (book_appointment_admin,
  -- chamada aqui pela sessão) exige membro da loja; o caminho sem pacote
  -- (bookAppointmentAdmin) também confere is_shop_member antes. Mesma regra nos dois
  -- caminhos, recusada logo aqui (auditoria, rodada 9)
  IF public.is_shop_member(_shop_id, _uid) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_AUTORIZADO');
  END IF;
  BEGIN
    PERFORM public.lock_appointment_actor_scope(_uid, _shop_id, _professional_id);
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_AUTORIZADO');
  END;
  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  -- a duração é a do serviço cadastrado, conferida no banco (auditoria, rodada 3):
  -- um fim mais curto deixaria a agenda livre por cima do resto do serviço, um mais
  -- longo bloquearia horário à toa. Mesma comparação exata da reserva pública.
  -- 3200: a do profissional, quando ele tem a própria
  SELECT coalesce(ps.duration_minutes, s.duration_minutes) INTO _duracao
    FROM public.services s
    LEFT JOIN public.professional_services ps
      ON ps.service_id = s.id AND ps.professional_id = _professional_id AND ps.shop_id = s.shop_id
   WHERE s.id = _service_id AND s.shop_id = _shop_id;
  IF _duracao IS NULL OR _duracao <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SERVICO_INVALIDO');
  END IF;
  IF _ends_at IS DISTINCT FROM (_starts_at + make_interval(mins => _duracao)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DURACAO_INVALIDA');
  END IF;

  -- o pacote é DESTE cliente NESTA loja, travado até o fim (duas reservas com o
  -- mesmo pacote se enfileiram e não gastam a mesma sessão)
  SELECT cp.id, cp.status, cp.expires_at, cp.sessions_used, cp.total_sessions, sp.service_ids
    INTO _pac
    FROM public.client_packages cp
    JOIN public.service_packages sp ON sp.id = cp.package_id
   WHERE cp.id = _client_package_id AND cp.shop_id = _shop_id AND cp.client_id = _client_id
     FOR UPDATE OF cp;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_INVALIDO');
  END IF;
  IF _pac.status = 'depleted' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_ESGOTADO');
  END IF;
  IF _pac.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_INATIVO');
  END IF;
  IF _pac.expires_at IS NOT NULL AND _pac.expires_at < now() THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_VENCIDO');
  END IF;
  IF _pac.sessions_used >= _pac.total_sessions THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_ESGOTADO');
  END IF;
  -- pacote sem lista de serviços vale para todos (como listClientPackagesForService)
  IF coalesce(cardinality(_pac.service_ids), 0) > 0 AND NOT (_service_id = ANY (_pac.service_ids)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_NAO_COBRE');
  END IF;

  -- o atendimento pelo caminho da reserva da equipe (choque, bloqueio, trava do
  -- profissional), com preço 0: pago pelo pacote
  SELECT * INTO _res FROM public.book_appointment_admin(
    _shop_id, _professional_id, _service_id, _client_id, _starts_at, _ends_at, 0,
    'Pago via pacote (sessão consumida)', _confirmar_google, _confirmar_expediente);
  IF _res.ok IS NOT TRUE OR _res.appointment_id IS NULL THEN
    -- nada foi gravado: a sessão do pacote não é consumida
    RETURN jsonb_build_object('ok', false, 'code', coalesce(_res.error, 'internal_error'));
  END IF;

  UPDATE public.client_packages
     SET sessions_used = sessions_used + 1,
         status = CASE WHEN sessions_used + 1 >= total_sessions THEN 'depleted' ELSE status END
   WHERE id = _client_package_id;
  _restantes := _pac.total_sessions - _pac.sessions_used - 1;

  -- a ligação atendimento -> pacote consumido (auditoria; também impede série
  -- de atendimento pago por pacote em brizu_criar_recorrencia)
  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  SELECT _res.appointment_id, _shop_id, 'pacote', a.status, a.status, _uid, 'equipe', NULL,
         jsonb_build_object('client_package_id', _client_package_id,
                            'sessions_used', _pac.sessions_used + 1,
                            'total_sessions', _pac.total_sessions)
    FROM public.appointments a WHERE a.id = _res.appointment_id;

  RETURN jsonb_build_object('ok', true, 'appointment_id', _res.appointment_id,
    'sessions_left', _restantes);
END;
$function$;

-- 6) a vitrine: igual à 20261124003150, e cada serviço anuncia o menor preço de quem o faz. 'preco_tipo' só aparece
--    quando o preço não é único (o JSON da loja que não usa fica como era). O índice parcial deixa barata a pergunta
--    "alguém tem preço próprio neste serviço?", feita uma vez por serviço.
CREATE INDEX professional_services_com_preco_idx ON public.professional_services (service_id) WHERE price IS NOT NULL;

CREATE OR REPLACE VIEW dz23_public_projection.barber_catalog_profiles WITH (security_barrier='true') AS
 SELECT p.id AS profile_id,
    p.id AS pre_registration_id,
    p.claimed_shop_id AS shop_id,
    p.slug,
    COALESCE(s.name, p.name) AS name,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE COALESCE(s.description, p.description)
        END AS description,
    COALESCE(s.address, p.address) AS address,
    p.neighborhood,
    COALESCE(s.city, p.city) AS city,
    COALESCE(s.state, p.state) AS state,
        CASE
            WHEN (p.claimed_shop_id IS NOT NULL) THEN s.phone
            ELSE NULL::text
        END AS phone,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', ((COALESCE(faixa.menor, svc.price) * (100)::numeric))::bigint, 'duracao_min', svc.duration_minutes) || CASE WHEN svc.preco_tipo <> 'fixo' THEN jsonb_build_object('preco_tipo', svc.preco_tipo) WHEN faixa.menor < faixa.maior THEN jsonb_build_object('preco_tipo', 'a_partir_de') ELSE '{}'::jsonb END ORDER BY svc.name) AS jsonb_agg
               FROM public.services svc
               LEFT JOIN LATERAL (
                 SELECT min(COALESCE(ps.price, svc.price)) AS menor, max(COALESCE(ps.price, svc.price)) AS maior
                   FROM public.professional_services ps
                   JOIN public.professionals quem ON quem.id = ps.professional_id AND quem.shop_id = ps.shop_id AND quem.active
                  WHERE ps.service_id = svc.id AND ps.shop_id = svc.shop_id
                    AND EXISTS (SELECT 1 FROM public.professional_services com
                                 WHERE com.service_id = svc.id AND com.price IS NOT NULL)
               ) faixa ON true
              WHERE ((svc.shop_id = s.id) AND (svc.active = true) AND (svc.public_visible = true))), '[]'::jsonb)
        END AS services,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '{}'::jsonb
            ELSE COALESCE(s.business_hours, '{}'::jsonb)
        END AS opening_hours,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE ( SELECT (item.value ->> 'storage_path'::text)
                   FROM jsonb_array_elements(p.media) item(value)
                  WHERE (((item.value ->> 'storage_path'::text) IS NOT NULL) AND ((item.value ->> 'storage_status'::text) = ANY (ARRAY['LOCAL_RECONCILED'::text, 'READY'::text])) AND (COALESCE((item.value ->> 'license_status'::text), (item.value ->> 'provenance_status'::text)) = 'APPROVED'::text) AND ((item.value ->> 'brand_review_status'::text) = 'APPROVED_NO_THIRD_PARTY_BRAND'::text) AND (upper(COALESCE((item.value ->> 'detected_brand'::text), ''::text)) <> 'APPBARBER'::text) AND (lower(COALESCE((item.value ->> 'storage_path'::text), ''::text)) !~~ '%appbarber%'::text))
                 LIMIT 1)
        END AS image_path,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN 'UNCLAIMED'::text
            WHEN ((p.ownership_verified_at IS NOT NULL) AND (s.claim_status = 'claimed'::text)) THEN 'VERIFIED'::text
            ELSE 'CLAIMED'::text
        END AS claim_state,
    (p.status = 'PUBLISHED'::text) AS published,
    ((p.claimed_shop_id IS NOT NULL) AND (s.bookings_enabled = true) AND (s.marketplace_visible = true) AND (s.plan_status = 'active'::text) AND CASE WHEN (pr.reavaliar_em > now()) THEN pr.pronta ELSE public.dz23_shop_ready_for_booking(s.id) END) AS booking_enabled,
    p.seo_indexable,
    'PRE_REGISTRATION'::text AS source_kind,
    GREATEST(p.updated_at, COALESCE(s.updated_at, p.updated_at)) AS updated_at,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL
            ELSE COALESCE(s.latitude, p.latitude)
        END AS latitude,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL
            ELSE COALESCE(s.longitude, p.longitude)
        END AS longitude,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'foto_propria', (SELECT perfil.foto_profissional_caminho FROM public.profiles perfil WHERE perfil.id = pro.user_id), 'photo_url',
                    CASE
                        WHEN (lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text) THEN NULL::text
                        ELSE pro.photo_url
                    END) ORDER BY pro.name) AS jsonb_agg
               FROM public.professionals pro
              WHERE ((pro.shop_id = s.id) AND (pro.active = true))), '[]'::jsonb)
        END AS professionals,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[]))
        END AS payment_methods,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN '[]'::jsonb
            ELSE COALESCE(s.amenities, '[]'::jsonb)
        END AS amenities,
    '[]'::jsonb AS social_links,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.instagram_url
        END AS instagram_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.facebook_url
        END AS facebook_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.tiktok_url
        END AS tiktok_url,
        CASE
            WHEN (p.claimed_shop_id IS NULL) THEN NULL::text
            ELSE s.website_url
        END AS website_url,
        CASE
            WHEN (p.claimed_shop_id IS NOT NULL) THEN s.ramos
            ELSE ARRAY['barbearia'::text]
        END AS ramos,
        CASE
            WHEN (s.city IS NOT NULL) THEN s.cidade_busca
            ELSE p.cidade_busca
        END AS cidade_busca,
    p.bairro_busca
   FROM ((public.pre_registered_businesses p
     LEFT JOIN public.shops s ON ((s.id = p.claimed_shop_id)))
     LEFT JOIN private.brizu_prontidao_loja pr ON ((pr.shop_id = s.id)))
  WHERE ((p.vertical = 'BARBER'::text) AND (p.catalog_visible = true) AND (p.catalog_classification = 'READY_FOR_CATALOG'::text) AND (p.provenance_status = 'APPROVED'::text) AND (p.status <> ALL (ARRAY['INVALID'::text, 'DUPLICATE'::text, 'OPTED_OUT'::text, 'SUSPENDED'::text])))
UNION ALL
 SELECT s.id AS profile_id,
    NULL::uuid AS pre_registration_id,
    s.id AS shop_id,
    s.slug,
    s.name,
    s.description,
    s.address,
    NULL::text AS neighborhood,
    s.city,
    s.state,
    s.phone,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('nome', svc.name, 'categoria', svc.category, 'valor_centavos', ((COALESCE(faixa.menor, svc.price) * (100)::numeric))::bigint, 'duracao_min', svc.duration_minutes) || CASE WHEN svc.preco_tipo <> 'fixo' THEN jsonb_build_object('preco_tipo', svc.preco_tipo) WHEN faixa.menor < faixa.maior THEN jsonb_build_object('preco_tipo', 'a_partir_de') ELSE '{}'::jsonb END ORDER BY svc.name) AS jsonb_agg
           FROM public.services svc
               LEFT JOIN LATERAL (
                 SELECT min(COALESCE(ps.price, svc.price)) AS menor, max(COALESCE(ps.price, svc.price)) AS maior
                   FROM public.professional_services ps
                   JOIN public.professionals quem ON quem.id = ps.professional_id AND quem.shop_id = ps.shop_id AND quem.active
                  WHERE ps.service_id = svc.id AND ps.shop_id = svc.shop_id
                    AND EXISTS (SELECT 1 FROM public.professional_services com
                                 WHERE com.service_id = svc.id AND com.price IS NOT NULL)
               ) faixa ON true
          WHERE ((svc.shop_id = s.id) AND (svc.active = true) AND (svc.public_visible = true))), '[]'::jsonb) AS services,
    COALESCE(s.business_hours, '{}'::jsonb) AS opening_hours,
    COALESCE(s.cover_url, s.logo_url) AS image_path,
    'VERIFIED'::text AS claim_state,
    true AS published,
    ((s.bookings_enabled = true) AND CASE WHEN (pr.reavaliar_em > now()) THEN pr.pronta ELSE public.dz23_shop_ready_for_booking(s.id) END) AS booking_enabled,
    s.seo_indexable,
    'SHOP'::text AS source_kind,
    s.updated_at,
    s.latitude,
    s.longitude,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('name', pro.name, 'specialty', pro.specialty, 'foto_propria', (SELECT perfil.foto_profissional_caminho FROM public.profiles perfil WHERE perfil.id = pro.user_id), 'photo_url',
                CASE
                    WHEN (lower(COALESCE(pro.photo_url, ''::text)) ~~ '%appbarber%'::text) THEN NULL::text
                    ELSE pro.photo_url
                END) ORDER BY pro.name) AS jsonb_agg
           FROM public.professionals pro
          WHERE ((pro.shop_id = s.id) AND (pro.active = true))), '[]'::jsonb) AS professionals,
    to_jsonb(COALESCE(s.payment_methods, ARRAY[]::text[])) AS payment_methods,
    COALESCE(s.amenities, '[]'::jsonb) AS amenities,
    '[]'::jsonb AS social_links,
    s.instagram_url,
    s.facebook_url,
    s.tiktok_url,
    s.website_url,
    s.ramos,
    s.cidade_busca,
    NULL::text AS bairro_busca
   FROM (public.shops s
     LEFT JOIN private.brizu_prontidao_loja pr ON ((pr.shop_id = s.id)))
  WHERE ((s.marketplace_visible = true) AND (s.claim_status = 'claimed'::text) AND (s.business_type = ANY (ARRAY['barbershop'::text, 'barbearia'::text, 'barber'::text])) AND (NOT (EXISTS ( SELECT 1
           FROM public.pre_registered_businesses p
          WHERE (p.claimed_shop_id = s.id)))));

COMMIT;
