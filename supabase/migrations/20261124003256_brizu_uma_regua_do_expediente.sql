-- E1 do expediente por profissional: UMA régua para "cabe no expediente" (roteiro, item 1.108).
-- A regra estava copiada em três funções. Agora só private.brizu_janelas_do_dia lê business_hours para decidir: devolve
-- as janelas do dia da loja, em instantes, já sem o intervalo. private.brizu_no_expediente pergunta a ela, e
-- private.brizu_remarcar_nucleo e public.dz23_validate_public_booking perguntam a private.brizu_no_expediente.
-- MUDA: a reserva pública (conta e convidado) olhava só o dia da semana do início e recusava 00:30 de sábado no expediente
-- de sexta 18:00 às 02:00, horário que a grade oferece. Passa a aceitar o que a grade oferece e a recusar o que não oferece.
-- A reserva pública deixa de prender (FOR KEY SHARE) a linha de business_hours: ela não impedia mudar o horário logo
-- depois da reserva, e atendimento já marcado não sai da agenda quando o horário muda.
-- Assinaturas e grants das funções que já existiam ficam iguais. Não altera nem apaga linha nenhuma. O espelho em
-- TypeScript é cabeNoExpediente (src/lib/agenda/motor/tempo-da-loja.ts); os casos de tests/sql/expediente-uma-regua.sql
-- valem para os dois.
-- Rollback: docs/deploy/rollback/20261124003256-desfaz-uma-regua-do-expediente.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.brizu_janelas_do_dia(_shop_id uuid, _dia date)
RETURNS TABLE(inicio timestamptz, fim timestamptz)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $janelas$
DECLARE
  _tz text;
  _bh record;
  _abre timestamptz;
  _fecha timestamptz;
  _pi timestamptz;
  _pf timestamptz;
BEGIN
  SELECT nullif(pg_catalog.btrim(s.timezone), '') INTO _tz FROM public.shops AS s WHERE s.id = _shop_id;
  -- fuso vazio é erro, nunca Brasília; nome que não existe dá erro sozinho no AT TIME ZONE abaixo
  IF _tz IS NULL THEN
    RAISE EXCEPTION 'estabelecimento sem fuso' USING ERRCODE = '22023';
  END IF;
  SELECT h.opens_at, h.closes_at, h.break_start, h.break_end INTO _bh
    FROM public.business_hours AS h   -- uma linha por loja e dia (business_hours_shop_id_weekday_key)
   WHERE h.shop_id = _shop_id
     AND h.weekday = extract(dow FROM _dia)::int
     AND h.closed = false
     AND h.opens_at IS NOT NULL
     AND h.closes_at IS NOT NULL
     -- abertura igual ao fechamento (em minutos, fora 00:00) é SEM expediente (20261124003035)
     AND NOT (floor(extract(epoch FROM h.closes_at) / 60) = floor(extract(epoch FROM h.opens_at) / 60)
          AND floor(extract(epoch FROM h.closes_at) / 60) <> 0);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- horário de parede que não existe no fuso (salto do horário de verão): o dia não vale, como no motor
  IF EXISTS (
    SELECT 1
      FROM (VALUES (_dia + _bh.opens_at), (_dia + _bh.closes_at), (_dia + 1 + _bh.closes_at),
                   (_dia + coalesce(_bh.break_start, _bh.opens_at)), (_dia + 1 + coalesce(_bh.break_start, _bh.opens_at)),
                   (_dia + coalesce(_bh.break_end, _bh.opens_at)), (_dia + 1 + coalesce(_bh.break_end, _bh.opens_at)),
                   ((_dia + 1)::timestamp)) AS t(parede)
     WHERE (t.parede AT TIME ZONE _tz) AT TIME ZONE _tz IS DISTINCT FROM t.parede
  ) THEN
    RETURN;
  END IF;
  _abre := (_dia + _bh.opens_at) AT TIME ZONE _tz;
  _fecha := (_dia + _bh.closes_at) AT TIME ZONE _tz;
  IF _fecha <= _abre THEN
    _fecha := (_dia + 1 + _bh.closes_at) AT TIME ZONE _tz;
  END IF;
  IF _bh.break_start IS NULL OR _bh.break_end IS NULL THEN
    RETURN QUERY SELECT _abre, _fecha;
    RETURN;
  END IF;
  _pi := (_dia + _bh.break_start) AT TIME ZONE _tz;
  IF _fecha > ((_dia + 1)::timestamp AT TIME ZONE _tz) AND _pi < _abre THEN
    _pi := (_dia + 1 + _bh.break_start) AT TIME ZONE _tz;
  END IF;
  _pf := (_dia + _bh.break_end) AT TIME ZONE _tz;
  IF _pf <= _pi THEN
    _pf := (_dia + 1 + _bh.break_end) AT TIME ZONE _tz;
  END IF;
  -- o que sobra antes e depois do intervalo; intervalo fora do expediente não corta nada
  RETURN QUERY
    SELECT j.i, j.f
      FROM (VALUES (_abre, least(_pi, _fecha)), (greatest(_pf, _abre), _fecha)) AS j(i, f)
     WHERE j.f > j.i;
END
$janelas$;

REVOKE ALL ON FUNCTION private.brizu_janelas_do_dia(uuid, date) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.brizu_no_expediente(_shop_id uuid, _starts_at timestamptz, _ends_at timestamptz)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $exp$
DECLARE
  _tz text;
BEGIN
  IF _shop_id IS NULL OR _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at THEN
    RETURN false;
  END IF;
  SELECT nullif(pg_catalog.btrim(s.timezone), '') INTO _tz FROM public.shops AS s WHERE s.id = _shop_id;
  IF _tz IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names AS z WHERE z.name = _tz) THEN
    RETURN false;
  END IF;
  -- cabe INTEIRO numa janela do dia local do início ou do dia anterior (expediente que passa da meia-noite)
  RETURN EXISTS (
    SELECT 1
      FROM pg_catalog.generate_series(0, 1) AS k
     CROSS JOIN LATERAL private.brizu_janelas_do_dia(_shop_id, (_starts_at AT TIME ZONE _tz)::date - k) AS j
     WHERE j.inicio <= _starts_at
       AND j.fim >= _ends_at
  );
END
$exp$;

CREATE OR REPLACE FUNCTION private.brizu_remarcar_nucleo(
  _appointment_id uuid,
  _starts_at timestamptz,
  _shop uuid,
  _prof uuid,
  _uid uuid,
  _link text
) RETURNS TABLE(ok boolean, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _motivo text;
  _apt record;
  _ends timestamptz;
  _p record;
  _horas numeric;
BEGIN
  -- ORDEM DAS TRAVAS (F26, etapa 3a): a trava do profissional ANTES da linha
  -- do atendimento, como na remarcação da Sofia (reschedule_appointment_safe)
  -- e nas reservas. Com a linha primeiro, o cliente e a Sofia remarcando o
  -- mesmo atendimento se esperavam em cruz e o Postgres derrubava um deles
  -- (40P01). O profissional vem da leitura sem trava acima; conferido de novo
  -- com a linha presa logo abaixo.
  PERFORM private.trava_profissional(_prof);

  SELECT a.id, a.shop_id, a.client_id, a.agendado_por, a.professional_id, a.status, a.starts_at, a.ends_at
    INTO _apt
    FROM public.appointments AS a
   WHERE a.id = _appointment_id
     FOR UPDATE;
  -- autorização inteira de novo com a linha travada
  IF NOT FOUND OR _apt.shop_id IS DISTINCT FROM _shop
     -- quem pode: o cliente logado, ou o link que ainda vale para ESTE horário
     OR NOT (CASE WHEN _link IS NULL
                  THEN public.eh_agendamento_do_usuario(_apt.client_id, _apt.agendado_por)
                  ELSE private.brizu_horario_do_hash(_link) IS NOT DISTINCT FROM _appointment_id
             END) THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  -- plano da loja: o cliente logado pela regra estreita (dz23_can_write lê
  -- dz23_plan_state, que não devolve linha para o cliente, e o barrava mesmo na
  -- loja ativa; 20261124002570); o link roda como servidor (dz23_can_write
  -- libera) e tem o plano conferido abaixo, com o motivo próprio
  IF (CASE WHEN _link IS NULL THEN private.brizu_loja_aceita_escrita(_shop)
           ELSE public.dz23_can_write(_shop) END) IS NOT TRUE THEN
    RETURN QUERY SELECT false, 'shop_read_only'::text; RETURN;
  END IF;
  -- a equipe trocou o profissional entre a leitura e a trava: a trava pega não
  -- é a do profissional atual. Pegar a outra agora (com a linha presa) traria
  -- o impasse de volta; o cliente tenta de novo
  IF _apt.professional_id IS DISTINCT FROM _prof THEN
    RETURN QUERY SELECT false, 'try_again'::text; RETURN;
  END IF;
  -- só agendamento em aberto E ainda por acontecer (um atendimento que já
  -- passou não é "ressuscitado" para o futuro)
  IF _apt.status NOT IN ('pending', 'confirmed') OR _apt.starts_at <= now() THEN
    RETURN QUERY SELECT false, 'already_closed'::text; RETURN;
  END IF;
  -- pelo link: começou, loja sem plano, pago online, janela ou limite, com a
  -- linha presa (dz23_can_write acima libera o servidor: o plano é conferido aqui)
  IF _link IS NOT NULL THEN
    _motivo := private.brizu_motivo_para_nao_remarcar(_appointment_id);
    IF _motivo IS NOT NULL THEN
      RETURN QUERY SELECT false, _motivo; RETURN;
    END IF;
  END IF;

  -- a duração é a do agendamento (não vem da tela); agendamento gravado com
  -- duração zero ou negativa (dado torto) não é remarcado
  IF _apt.ends_at IS NULL OR _apt.ends_at <= _apt.starts_at THEN
    RETURN QUERY SELECT false, 'invalid_time'::text; RETURN;
  END IF;
  _ends := _starts_at + (_apt.ends_at - _apt.starts_at);
  -- sem tolerância: o novo início tem de estar no futuro (o horário atual
  -- passa: o status acima já garante que ele é futuro)
  IF _starts_at <= now() THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;

  -- expediente: a régua única (20261124003256); o cliente não remarca para fora dele
  IF NOT private.brizu_no_expediente(_apt.shop_id, _starts_at, _ends) THEN
    RETURN QUERY SELECT false, 'outside_business_hours'::text; RETURN;
  END IF;
  -- mesmo horário: nada muda (DEPOIS do expediente: a regra vale para todo
  -- horário que o cliente manda, auditoria 002030, rodada 1)
  IF _starts_at = _apt.starts_at THEN
    RETURN QUERY SELECT true, NULL::text; RETURN;
  END IF;

  -- prazo da política: dentro da janela gratuita antes do horário ATUAL, não
  -- remarca (a remarcação não pode fugir da taxa de cancelamento)
  -- (FOUND, não "_p IS NOT NULL": um registro com qualquer coluna nula daria
  -- falso e pularia o prazo)
  _horas := extract(epoch FROM (_apt.starts_at - now())) / 3600.0;
  SELECT * INTO _p FROM public.barber_cancellation_policies WHERE shop_id = _apt.shop_id LIMIT 1;
  IF FOUND AND coalesce(_p.enabled, false)
     AND _horas < coalesce(_p.free_window_hours, 0) THEN
    RETURN QUERY SELECT false, 'reschedule_window_closed'::text; RETURN;
  END IF;

  -- choque de horário: já sob a mesma trava consultiva do profissional da
  -- gerência e das reservas (pega antes da linha; movimentos e reservas se
  -- enfileiram)
  IF EXISTS (
    SELECT 1 FROM public.appointments AS o
     WHERE o.professional_id = _apt.professional_id
       AND o.id <> _appointment_id
       AND o.status NOT IN ('canceled', 'no_show')
       AND tstzrange(o.starts_at, o.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;
  -- horário segurado por uma reserva viva (hold_slot, sob a mesma trava do
  -- profissional), de QUALQUER pessoa, inclusive o próprio cliente: a reserva
  -- dele é de OUTRO agendamento que ele está pagando, e remarcar este por cima
  -- daria dois atendimentos no mesmo horário (decisão do orquestrador,
  -- 2026-12-10). Relógio de agora: a reserva pode ter vencido na espera da trava
  IF EXISTS (
    SELECT 1 FROM public.appointment_holds AS h
     WHERE h.professional_id = _apt.professional_id
       AND h.expires_at > clock_timestamp()
       AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'horario_reservado_pagamento'::text; RETURN;
  END IF;
  -- agenda externa do profissional (Google): o motor da lista conta como
  -- ocupado, o banco também (como book_appointment_safe, 20261124001610;
  -- auditoria 002030, rodada 3)
  IF EXISTS (
    SELECT 1 FROM public.calendar_busy_blocks AS g
     WHERE g.professional_id = _apt.professional_id
       AND g.start_time < _ends AND g.end_time > _starts_at
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks AS b
     WHERE b.shop_id = _apt.shop_id
       AND (b.professional_id IS NULL OR b.professional_id = _apt.professional_id)
       AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'blocked'::text; RETURN;
  END IF;

  BEGIN
    UPDATE public.appointments
       SET starts_at = _starts_at, ends_at = _ends, updated_at = now(),
           -- quem e quando, nos dois caminhos (pelo link não há usuário)
           rescheduled_at = now(), rescheduled_by = _uid
     WHERE id = _appointment_id;
  EXCEPTION
    -- última barreira: a restrição appointments_no_overlap
    WHEN exclusion_violation THEN
      RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_appointment_id, _apt.shop_id, 'horario', _apt.status, _apt.status, _uid, 'cliente',
     CASE WHEN _link IS NOT NULL THEN 'link' END,
     jsonb_build_object(
       'de', jsonb_build_object('starts_at', _apt.starts_at, 'ends_at', _apt.ends_at),
       'para', jsonb_build_object('starts_at', _starts_at, 'ends_at', _ends)));

  IF _link IS NOT NULL THEN
    UPDATE private.brizu_links_do_horario SET remarcacoes = remarcacoes + 1
     WHERE token_hash = decode(_link, 'hex');
  END IF;

  RETURN QUERY SELECT true, NULL::text;
END;
$$;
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

  -- expediente: a régua única (20261124003256), a mesma da grade, da equipe, da Sofia e da remarcação. Olha também o
  -- dia anterior: 00:30 de sábado cabe no expediente de sexta que fecha às 02:00
  IF NOT private.brizu_no_expediente(_shop_id, _starts_at, _ends_at) THEN
    RETURN QUERY SELECT 'outside_business_hours'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  RETURN QUERY SELECT NULL::text, coalesce(_vinculo.price, _service.price), _duracao;
END;
$function$;
COMMIT;
