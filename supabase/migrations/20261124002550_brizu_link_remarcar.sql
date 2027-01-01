-- F27, fatia 2 (parte B2): remarcar o horário pelo link, sem conta.
--
-- As regras são as da remarcação do cliente logado: o miolo de
-- reschedule_appointment_authorized passa para private.brizu_remarcar_nucleo,
-- usado pelos dois, para não se separarem. Pelo link valem ainda os bloqueios
-- do cancelamento, a janela da política e o limite de 2 remarcações por horário
-- (somando os links de todos os lembretes).

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE private.brizu_links_do_horario
  ADD COLUMN IF NOT EXISTS remarcacoes smallint NOT NULL DEFAULT 0;

-- nulo = pode remarcar pelo link
CREATE OR REPLACE FUNCTION private.brizu_motivo_para_nao_remarcar(_appointment_id uuid)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _motivo text := private.brizu_motivo_para_nao_cancelar(_appointment_id);
BEGIN
  IF _motivo IS NOT NULL THEN
    RETURN _motivo;
  END IF;
  -- a janela da remarcação vale mesmo quando a loja não cobra taxa (é a do app)
  IF EXISTS (
    SELECT 1 FROM public.appointments a
      JOIN public.barber_cancellation_policies p ON p.shop_id = a.shop_id
     WHERE a.id = _appointment_id AND coalesce(p.enabled, false)
       AND a.starts_at - now() < make_interval(hours => coalesce(p.free_window_hours, 0)::int)
  ) THEN
    RETURN 'janela';
  END IF;
  IF (SELECT coalesce(sum(l.remarcacoes), 0) FROM private.brizu_links_do_horario l
       WHERE l.appointment_id = _appointment_id) >= 2 THEN
    RETURN 'limite';
  END IF;
  RETURN NULL;
END $$;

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
  _tz text;
  _dia date;
  _bh record;
  _abre timestamptz;
  _fecha timestamptz;
  _pi timestamptz;
  _pf timestamptz;
  _no_expediente boolean := false;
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
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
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

  -- expediente da loja (20261124002030): a MESMA regra do motor de
  -- disponibilidade; o cliente não remarca para fora dele
  SELECT nullif(btrim(s.timezone), '') INTO _tz FROM public.shops AS s WHERE s.id = _apt.shop_id;
  IF _tz IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names AS z WHERE z.name = _tz) THEN
    RETURN QUERY SELECT false, 'outside_business_hours'::text; RETURN;
  END IF;
  -- o dia local do início e o anterior (expediente que passa da meia-noite)
  FOR _dia IN SELECT (_starts_at AT TIME ZONE _tz)::date - k FROM generate_series(0, 1) AS k LOOP
    SELECT h.opens_at, h.closes_at, h.break_start, h.break_end INTO _bh
      FROM public.business_hours AS h
     WHERE h.shop_id = _apt.shop_id
       AND h.weekday = extract(dow FROM _dia)::int
       AND h.closed = false
       AND h.opens_at IS NOT NULL
       AND h.closes_at IS NOT NULL;   -- uma linha por loja e dia (business_hours_shop_id_weekday_key)
    CONTINUE WHEN NOT FOUND;
    -- horário de parede que não existe no fuso (salto do horário de verão):
    -- o dia não vale, como no motor (zonedLocalEpoch devolve null). Hoje o
    -- fuso é único e sem horário de verão (shops_timezone_unico_chk); a regra
    -- fica igual dos dois lados mesmo assim (auditoria 002030, rodada 1)
    CONTINUE WHEN EXISTS (
      SELECT 1
        FROM (VALUES (_dia + _bh.opens_at), (_dia + _bh.closes_at), (_dia + 1 + _bh.closes_at),
                     (_dia + coalesce(_bh.break_start, _bh.opens_at)), (_dia + 1 + coalesce(_bh.break_start, _bh.opens_at)),
                     (_dia + coalesce(_bh.break_end, _bh.opens_at)), (_dia + 1 + coalesce(_bh.break_end, _bh.opens_at)),
                     ((_dia + 1)::timestamp)) AS t(parede)
       WHERE (t.parede AT TIME ZONE _tz) AT TIME ZONE _tz IS DISTINCT FROM t.parede
    );
    _abre := (_dia + _bh.opens_at) AT TIME ZONE _tz;
    _fecha := (_dia + _bh.closes_at) AT TIME ZONE _tz;
    IF _fecha <= _abre THEN
      _fecha := (_dia + 1 + _bh.closes_at) AT TIME ZONE _tz;
    END IF;
    CONTINUE WHEN _starts_at < _abre OR _ends > _fecha;
    IF _bh.break_start IS NOT NULL AND _bh.break_end IS NOT NULL THEN
      _pi := (_dia + _bh.break_start) AT TIME ZONE _tz;
      IF _fecha > ((_dia + 1)::timestamp AT TIME ZONE _tz) AND _pi < _abre THEN
        _pi := (_dia + 1 + _bh.break_start) AT TIME ZONE _tz;
      END IF;
      _pf := (_dia + _bh.break_end) AT TIME ZONE _tz;
      IF _pf <= _pi THEN
        _pf := (_dia + 1 + _bh.break_end) AT TIME ZONE _tz;
      END IF;
      CONTINUE WHEN tstzrange(_pi, _pf, '[)') && tstzrange(_starts_at, _ends, '[)');
    END IF;
    _no_expediente := true;
    EXIT;
  END LOOP;
  IF NOT _no_expediente THEN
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

CREATE OR REPLACE FUNCTION public.reschedule_appointment_authorized(
  _appointment_id uuid,
  _starts_at timestamptz
) RETURNS TABLE(ok boolean, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _prof uuid;
BEGIN
  IF _uid IS NULL THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  -- nulo ou valor especial (infinity/-infinity) não é horário de agenda
  IF _appointment_id IS NULL OR _starts_at IS NULL OR NOT isfinite(_starts_at) THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;

  -- autoriza sem trava (quem não é o cliente não trava a linha de ninguém);
  -- 20261124002330: dono da ficha OU quem agendou logado (agendado_por)
  SELECT a.shop_id, a.professional_id INTO _shop, _prof
    FROM public.appointments AS a
   WHERE a.id = _appointment_id
     AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por);
  IF _shop IS NULL THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  -- loja/plano somente leitura: nem o cliente grava (como a gerência)
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN QUERY SELECT false, 'shop_read_only'::text; RETURN;
  END IF;

  -- o resto (travas, expediente, choque, histórico) é o miolo que o link usa
  RETURN QUERY SELECT * FROM private.brizu_remarcar_nucleo(
    _appointment_id, _starts_at, _shop, _prof, _uid, NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_horario_pelo_link(_hash text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'loja', s.name, 'slug', s.slug, 'telefone', s.phone,
    'endereco', s.address, 'bairro', s.neighborhood, 'cidade', s.city, 'uf', s.state,
    'fuso', coalesce(nullif(btrim(s.timezone), ''), 'America/Sao_Paulo'),
    'servico', sv.name, 'profissional', p.name,
    'inicio', a.starts_at, 'fim', a.ends_at,
    'confirmado', a.client_confirmed_at IS NOT NULL,
    'pode_confirmar', a.client_confirmed_at IS NULL AND a.starts_at > now(),
    'nao_cancela', private.brizu_motivo_para_nao_cancelar(a.id),
    'nao_remarca', private.brizu_motivo_para_nao_remarcar(a.id)
  )
    FROM public.appointments a
    JOIN public.shops s ON s.id = a.shop_id
    LEFT JOIN public.services sv ON sv.id = a.service_id AND sv.shop_id = a.shop_id
    LEFT JOIN public.professionals p ON p.id = a.professional_id AND p.shop_id = a.shop_id
   -- (SELECT ...): a função roda uma vez e a busca usa a chave do horário
   WHERE a.id = (SELECT private.brizu_horario_do_hash(_hash));
$$;

-- só o servidor: os dados para listar os horários livres (não vão para a tela)
CREATE OR REPLACE FUNCTION public.brizu_link_para_horarios(_hash text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', a.id, 'shop_id', a.shop_id, 'professional_id', a.professional_id,
    'service_id', a.service_id, 'starts_at', a.starts_at, 'ends_at', a.ends_at)
    FROM public.appointments a
   WHERE a.id = (SELECT private.brizu_horario_do_hash(_hash))
     AND private.brizu_motivo_para_nao_remarcar(a.id) IS NULL;
$$;

-- 'remarcado', 'invalido' ou o motivo (os do link e os do miolo)
CREATE OR REPLACE FUNCTION public.brizu_link_remarcar(_hash text, _starts_at timestamptz)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _id uuid := private.brizu_horario_do_hash(_hash);
  _shop uuid;
  _prof uuid;
  _r record;
BEGIN
  IF _id IS NULL THEN
    RETURN 'invalido';
  END IF;
  IF _starts_at IS NULL OR NOT isfinite(_starts_at) THEN
    RETURN 'invalid_date';
  END IF;
  SELECT a.shop_id, a.professional_id INTO _shop, _prof
    FROM public.appointments a WHERE a.id = _id;
  SELECT * INTO _r FROM private.brizu_remarcar_nucleo(_id, _starts_at, _shop, _prof, NULL, _hash);
  IF _r.ok THEN
    RETURN 'remarcado';
  END IF;
  RETURN CASE WHEN _r.error = 'not_authorized' THEN 'invalido' ELSE _r.error END;
END $$;

REVOKE ALL ON FUNCTION private.brizu_motivo_para_nao_remarcar(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.brizu_remarcar_nucleo(uuid, timestamptz, uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_link_para_horarios(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_link_remarcar(text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_link_para_horarios(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_link_remarcar(text, timestamptz) TO service_role;

COMMIT;
