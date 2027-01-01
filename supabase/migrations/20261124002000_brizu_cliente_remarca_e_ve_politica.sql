-- Área do cliente no app: remarcar e ver a política ao cancelar (decisão do
-- orquestrador, 2026-12-03).
--
-- Antes: src/components/app/appointment-actions.tsx chamava pelo navegador
-- reschedule_appointment e politica_de_cancelamento_do_agendamento, que só
-- service_role executa. O cliente não conseguia remarcar ("permission denied")
-- e o aviso de taxa ao cancelar nunca aparecia.
--
-- politica_de_cancelamento_do_agendamento: já confere por dentro quem chama
-- (service_role, membro da loja ou o PRÓPRIO cliente do agendamento, pelo
-- auth.uid()) e para os outros não devolve nada; só lê. Ganha EXECUTE para
-- authenticated (anon e PUBLIC continuam sem).
--
-- reschedule_appointment NÃO serve para o navegador do cliente: aceita
-- qualquer duração vinda da tela, não confere o estado (remarcaria um
-- agendamento cancelado ou concluído), ignora o prazo da política e não grava
-- histórico. Continua só para service_role. O cliente usa a função nova
-- reschedule_appointment_authorized(_appointment_id, _starts_at), com o ator =
-- auth.uid():
--   * só o cliente DONO do agendamento (clients.user_id ou auth_user_id),
--     conferido sem trava e de novo com a linha travada (FOR UPDATE); quem não
--     é recebe not_authorized, igual a agendamento inexistente;
--   * loja/plano somente leitura (dz23_can_write) recusa com shop_read_only,
--     antes e depois de travar, como a gerência;
--   * só pending ou confirmed e ainda por acontecer (senão already_closed);
--   * a duração é a do agendamento (não vem da tela; duração gravada zero ou
--     negativa recusa com invalid_time); não remarca para o passado;
--   * prazo da política: com a política ligada, dentro da janela gratuita
--     (free_window_hours) antes do horário atual não remarca
--     (reschedule_window_closed): remarcar não pode ser o jeito de fugir da taxa;
--   * choque de horário no banco com a MESMA trava consultiva do profissional
--     que a gerência (brizu_mover_atendimento) e as reservas usam; horário
--     segurado por reserva em andamento de outra pessoa (appointment_holds);
--     bloqueio da
--     loja ou do profissional (feriado) recusa; a restrição
--     appointments_no_overlap é a última barreira;
--   * histórico em appointment_status_history (evento 'horario', origem
--     'cliente', de/para no detalhe).
BEGIN;

REVOKE ALL ON FUNCTION public.politica_de_cancelamento_do_agendamento(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.politica_de_cancelamento_do_agendamento(uuid) TO authenticated, service_role;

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
  _apt record;
  _ends timestamptz;
  _p record;
  _horas numeric;
BEGIN
  IF _uid IS NULL THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  -- nulo ou valor especial (infinity/-infinity) não é horário de agenda
  IF _appointment_id IS NULL OR _starts_at IS NULL OR NOT isfinite(_starts_at) THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;

  -- autoriza sem trava (quem não é o cliente não trava a linha de ninguém)
  SELECT a.shop_id INTO _shop
    FROM public.appointments AS a
    JOIN public.clients AS c ON c.id = a.client_id
   WHERE a.id = _appointment_id
     AND (c.user_id = _uid OR c.auth_user_id = _uid);
  IF _shop IS NULL THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  -- loja/plano somente leitura: nem o cliente grava (como a gerência)
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN QUERY SELECT false, 'shop_read_only'::text; RETURN;
  END IF;

  SELECT a.id, a.shop_id, a.client_id, a.professional_id, a.status, a.starts_at, a.ends_at
    INTO _apt
    FROM public.appointments AS a
   WHERE a.id = _appointment_id
     FOR UPDATE;
  -- autorização inteira de novo com a linha travada
  IF NOT FOUND OR _apt.shop_id IS DISTINCT FROM _shop OR NOT EXISTS (
    SELECT 1 FROM public.clients AS c
     WHERE c.id = _apt.client_id AND (c.user_id = _uid OR c.auth_user_id = _uid)
  ) THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN QUERY SELECT false, 'shop_read_only'::text; RETURN;
  END IF;
  -- só agendamento em aberto E ainda por acontecer (um atendimento que já
  -- passou não é "ressuscitado" para o futuro)
  IF _apt.status NOT IN ('pending', 'confirmed') OR _apt.starts_at <= now() THEN
    RETURN QUERY SELECT false, 'already_closed'::text; RETURN;
  END IF;

  -- a duração é a do agendamento (não vem da tela); agendamento gravado com
  -- duração zero ou negativa (dado torto) não é remarcado
  IF _apt.ends_at IS NULL OR _apt.ends_at <= _apt.starts_at THEN
    RETURN QUERY SELECT false, 'invalid_time'::text; RETURN;
  END IF;
  _ends := _starts_at + (_apt.ends_at - _apt.starts_at);
  IF _starts_at = _apt.starts_at THEN
    RETURN QUERY SELECT true, NULL::text; RETURN;     -- nada muda
  END IF;
  -- sem tolerância: o novo início tem de estar no futuro
  IF _starts_at <= now() THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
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

  -- choque de horário: a mesma trava consultiva do profissional da gerência e
  -- das reservas (movimentos e reservas se enfileiram)
  PERFORM pg_advisory_xact_lock(hashtextextended(_apt.professional_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.appointments AS o
     WHERE o.professional_id = _apt.professional_id
       AND o.id <> _appointment_id
       AND o.status NOT IN ('canceled', 'no_show')
       AND tstzrange(o.starts_at, o.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;
  -- horário segurado por uma reserva em andamento de OUTRA pessoa (hold_slot,
  -- sob a mesma trava do profissional): não toma
  IF EXISTS (
    SELECT 1 FROM public.appointment_holds AS h
     WHERE h.professional_id = _apt.professional_id
       AND h.expires_at > now()
       AND h.held_by IS DISTINCT FROM _uid
       AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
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
       SET starts_at = _starts_at, ends_at = _ends, updated_at = now()
     WHERE id = _appointment_id;
  EXCEPTION
    -- última barreira: a restrição appointments_no_overlap
    WHEN exclusion_violation THEN
      RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_appointment_id, _apt.shop_id, 'horario', _apt.status, _apt.status, _uid, 'cliente', NULL,
     jsonb_build_object(
       'de', jsonb_build_object('starts_at', _apt.starts_at, 'ends_at', _apt.ends_at),
       'para', jsonb_build_object('starts_at', _starts_at, 'ends_at', _ends)));

  RETURN QUERY SELECT true, NULL::text;
END;
$$;

REVOKE ALL ON FUNCTION public.reschedule_appointment_authorized(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reschedule_appointment_authorized(uuid, timestamptz) TO authenticated, service_role;

COMMIT;
