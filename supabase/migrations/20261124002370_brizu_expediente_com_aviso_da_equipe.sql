-- F26, etapa 4 (decisão E2): fora do expediente, a equipe marca com aviso e
-- confirmação; a Sofia nunca.
--
-- Antes, o painel, o pacote, o arrastar na agenda e a Sofia (remarcação e
-- reserva por mensagem) marcavam fora do expediente da loja sem nenhum aviso; só
-- o agendamento público, o WhatsApp, o cliente logado e a remarcação pelo
-- cliente conferiam.
--
-- Agora:
-- 1. private.brizu_no_expediente(loja, início, fim): a MESMA regra do motor de
--    disponibilidade e da remarcação pelo cliente (fuso da loja, dia anterior
--    para o expediente que passa da meia-noite, intervalo do almoço fora).
-- 2. book_appointment_admin, book_appointment_admin_authorized,
--    brizu_agendar_com_pacote e brizu_mover_atendimento ganham
--    `_confirmar_expediente boolean DEFAULT false` (DROP da assinatura da
--    20261124002320 e CREATE; EXECUTE e COMMENT iguais). Fora do expediente e
--    sem a confirmação, recusam com 'fora_do_expediente' (no mover,
--    'FORA_DO_EXPEDIENTE'). A checagem vem depois das recusas firmes (ocupado,
--    reserva de pagamento viva, bloqueio da loja) e antes do aviso do Google.
--    Quem chama por posição não confirma: a reserva da Sofia e o "qualquer
--    profissional" recusam; a recorrência pula a repetição com o motivo.
-- 3. reschedule_appointment_safe (Sofia do barbeiro) recusa sempre.
-- Não redefine reschedule_appointment_authorized, cancel_appointment nem
-- book_appointment_guest. Prova: tests/sql/expediente-aviso-da-equipe.sql.
BEGIN;

-- a regra do expediente, uma só para a equipe e a Sofia
CREATE FUNCTION private.brizu_no_expediente(_shop_id uuid, _starts_at timestamptz, _ends_at timestamptz)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $exp$
DECLARE
  _tz text;
  _dia date;
  _bh record;
  _abre timestamptz;
  _fecha timestamptz;
  _pi timestamptz;
  _pf timestamptz;
BEGIN
  IF _shop_id IS NULL OR _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at THEN
    RETURN false;
  END IF;
  -- a MESMA regra do motor de disponibilidade e da remarcação pelo cliente
  -- (reschedule_appointment_authorized, 20261124002030): fuso da loja, o dia
  -- local do início e o anterior (expediente que passa da meia-noite), dia que
  -- não existe no fuso não vale, e o intervalo do almoço fica de fora
  SELECT nullif(pg_catalog.btrim(s.timezone), '') INTO _tz FROM public.shops AS s WHERE s.id = _shop_id;
  IF _tz IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names AS z WHERE z.name = _tz) THEN
    RETURN false;
  END IF;
  FOR _dia IN SELECT (_starts_at AT TIME ZONE _tz)::date - k FROM pg_catalog.generate_series(0, 1) AS k LOOP
    SELECT h.opens_at, h.closes_at, h.break_start, h.break_end INTO _bh
      FROM public.business_hours AS h
     WHERE h.shop_id = _shop_id
       AND h.weekday = extract(dow FROM _dia)::int
       AND h.closed = false
       AND h.opens_at IS NOT NULL
       AND h.closes_at IS NOT NULL;
    CONTINUE WHEN NOT FOUND;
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
    CONTINUE WHEN _starts_at < _abre OR _ends_at > _fecha;
    IF _bh.break_start IS NOT NULL AND _bh.break_end IS NOT NULL THEN
      _pi := (_dia + _bh.break_start) AT TIME ZONE _tz;
      IF _fecha > ((_dia + 1)::timestamp AT TIME ZONE _tz) AND _pi < _abre THEN
        _pi := (_dia + 1 + _bh.break_start) AT TIME ZONE _tz;
      END IF;
      _pf := (_dia + _bh.break_end) AT TIME ZONE _tz;
      IF _pf <= _pi THEN
        _pf := (_dia + 1 + _bh.break_end) AT TIME ZONE _tz;
      END IF;
      CONTINUE WHEN tstzrange(_pi, _pf, '[)') && tstzrange(_starts_at, _ends_at, '[)');
    END IF;
    RETURN true;
  END LOOP;
  RETURN false;
END
$exp$;

COMMENT ON FUNCTION private.brizu_no_expediente(uuid, timestamptz, timestamptz) IS
  'F26 (E2): o horário cabe no expediente da loja, na mesma regra do motor de disponibilidade e da remarcação pelo cliente.';

-- só o dono das funções da agenda (SECURITY DEFINER) a chama
REVOKE ALL ON FUNCTION private.brizu_no_expediente(uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- assinaturas antigas: sai cada uma e entra a nova, com _confirmar_expediente
DROP FUNCTION public.book_appointment_admin_authorized(uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, boolean);
DROP FUNCTION public.brizu_agendar_com_pacote(uuid, uuid, uuid, uuid, timestamptz, timestamptz, uuid, boolean);
DROP FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean);
DROP FUNCTION public.book_appointment_admin(uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, boolean);

-- book_appointment_admin (só o dono das funções da agenda a executa)
CREATE FUNCTION public.book_appointment_admin(_shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _price numeric, _notes text DEFAULT NULL::text, _confirmar_google boolean DEFAULT false, _confirmar_expediente boolean DEFAULT false)
 RETURNS TABLE(ok boolean, appointment_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _id uuid;
  _hold_ate timestamptz;
BEGIN

-- DZ23 TENANT AUTHZ (migration 232) --
IF coalesce(auth.role(), '') <> 'service_role'
   AND NOT (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid())) THEN
  RETURN QUERY SELECT false, NULL::uuid, 'forbidden'::text; RETURN;
END IF;
 IF _shop_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.shops WHERE id = _shop_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'shop_not_found'::text; RETURN;
  END IF;
  IF _client_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clients WHERE id = _client_id AND shop_id = _shop_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'client_not_found'::text; RETURN;
  END IF;
  IF _professional_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.professionals WHERE id = _professional_id AND shop_id = _shop_id AND active = true) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'professional_required'::text; RETURN;
  END IF;
  IF _service_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.services WHERE id = _service_id AND shop_id = _shop_id AND active = true) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'service_required'::text; RETURN;
  END IF;
  IF _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_time'::text; RETURN;
  END IF;
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_date'::text; RETURN;
  END IF;

  PERFORM private.trava_profissional(_professional_id);

  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text; RETURN;
  END IF;

  -- horário segurado por uma reserva viva (o pagamento online em andamento,
  -- de qualquer cliente, inclusive o mesmo): a equipe não marca por cima; a
  -- tela busca até quando a reserva vale (F26, etapa 3a, decisão E1)
  SELECT max(h.expires_at) INTO _hold_ate
    FROM public.appointment_holds AS h
   WHERE h.professional_id = _professional_id
     -- relógio de AGORA, não o do início da transação: depois de esperar a
     -- trava, a reserva pode ter vencido no meio (auditoria Codex, rodada 2)
     AND h.expires_at > clock_timestamp()
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)');
  IF _hold_ate IS NOT NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'horario_reservado_pagamento'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id AND (professional_id IS NULL OR professional_id = _professional_id)
      AND (reason IS NULL OR left(reason, 5) <> 'gcal:')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'blocked'::text; RETURN;
  END IF;

  -- fora do expediente da loja (a MESMA regra do motor de disponibilidade): a
  -- equipe pode marcar (encaixe fora de hora), mas só confirmando depois do
  -- aviso (F26, etapa 4, decisão E2). Vem depois das recusas firmes e antes do
  -- aviso do Google
  IF NOT coalesce(_confirmar_expediente, false)
     AND NOT private.brizu_no_expediente(_shop_id, _starts_at, _ends_at) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'fora_do_expediente'::text; RETURN;
  END IF;

  -- agenda do Google do profissional (calendar_busy_blocks): a equipe pode
  -- marcar por cima, mas só confirmando depois do aviso (F26, etapa 3b,
  -- decisão E1). Vem depois das recusas firmes (ocupado, reserva viva,
  -- bloqueio): o aviso só aparece quando é a única coisa no caminho
  IF NOT coalesce(_confirmar_google, false) AND (EXISTS (
      SELECT 1 FROM public.calendar_busy_blocks AS g
       WHERE g.professional_id = _professional_id
         AND g.start_time < _ends_at AND g.end_time > _starts_at
    ) OR EXISTS (
      SELECT 1 FROM public.barber_schedule_blocks AS gb
       WHERE gb.professional_id = _professional_id
         AND left(gb.reason, 5) = 'gcal:'
         AND tstzrange(gb.starts_at, gb.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
    )) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'conflito_google'::text; RETURN;
  END IF;

  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, notes)
  VALUES (_shop_id, _professional_id, _service_id, _client_id, _starts_at, _ends_at, 'confirmed', COALESCE(_price, 0), _notes)
  RETURNING id INTO _id;

  RETURN QUERY SELECT true, _id, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
  -- o Postgres derrubou esta transação num impasse de travas (40P01): tentar
  -- de novo resolve (antes caía em internal_error)
  WHEN deadlock_detected THEN
    RETURN QUERY SELECT false, NULL::uuid, 'try_again'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, NULL::uuid, 'internal_error'::text;
END; $function$;
REVOKE ALL ON FUNCTION public.book_appointment_admin(uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- book_appointment_admin_authorized (o servidor do painel, service_role)
CREATE FUNCTION public.book_appointment_admin_authorized(_actor_id uuid, _shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _price numeric, _notes text DEFAULT NULL::text, _confirmar_google boolean DEFAULT false, _confirmar_expediente boolean DEFAULT false)
 RETURNS TABLE(ok boolean, appointment_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
  perform public.lock_appointment_actor_scope(_actor_id, _shop_id, _professional_id);

  return query
  select booked.ok, booked.appointment_id, booked.error
  from public.book_appointment_admin(
    _shop_id,
    _professional_id,
    _service_id,
    _client_id,
    _starts_at,
    _ends_at,
    _price,
    _notes,
    _confirmar_google,
    _confirmar_expediente
  ) booked;
end;
$function$;
REVOKE ALL ON FUNCTION public.book_appointment_admin_authorized(uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.book_appointment_admin_authorized(uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, boolean, boolean) TO service_role;

-- brizu_agendar_com_pacote (a sessão da equipe)
CREATE FUNCTION public.brizu_agendar_com_pacote(_shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _client_package_id uuid, _confirmar_google boolean DEFAULT false, _confirmar_expediente boolean DEFAULT false)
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
  SELECT s.duration_minutes INTO _duracao
    FROM public.services s WHERE s.id = _service_id AND s.shop_id = _shop_id;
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
REVOKE ALL ON FUNCTION public.brizu_agendar_com_pacote(uuid, uuid, uuid, uuid, timestamptz, timestamptz, uuid, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_com_pacote(uuid, uuid, uuid, uuid, timestamptz, timestamptz, uuid, boolean, boolean) TO authenticated;
COMMENT ON FUNCTION public.brizu_agendar_com_pacote(uuid, uuid, uuid, uuid, timestamptz, timestamptz, uuid, boolean, boolean) IS
  'Agendamento rápido usando pacote: cria o atendimento (preço 0, pelo caminho de book_appointment_admin) e consome a sessão do pacote do cliente na MESMA transação; quem: a regra de lock_appointment_actor_scope; pacote do cliente nesta loja, ativo, no prazo, com sessão e que cubra o serviço; fora do expediente só com _confirmar_expediente e conflito com a agenda do Google só com _confirmar_google (avisos na tela).';

-- brizu_mover_atendimento (a sessão da equipe)
CREATE FUNCTION public.brizu_mover_atendimento(_appointment_id uuid, _professional_id uuid, _starts_at timestamp with time zone, _confirmar_google boolean DEFAULT false, _confirmar_expediente boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _apt record;
  _ends timestamptz;
  _hold_ate timestamptz;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _appointment_id IS NULL OR _professional_id IS NULL OR _starts_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;

  -- autoriza sem trava (quem não tem acesso não trava a linha de ninguém)
  SELECT a.shop_id INTO _shop FROM public.appointments a WHERE a.id = _appointment_id;
  IF _shop IS NULL OR NOT public.brizu_operador_da_agenda(_shop, _uid) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;

  -- o profissional de destino é desta loja e está ativo ANTES de pegar a trava
  -- dele (quem opera a agenda não trava a chave de um profissional qualquer)
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals p
     WHERE p.id = _professional_id AND p.shop_id = _shop AND p.active = true
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_INVALIDO');
  END IF;

  -- ORDEM DAS TRAVAS (F26, etapa 3a): a trava do profissional de destino ANTES
  -- da linha do atendimento, como na remarcação da Sofia
  -- (reschedule_appointment_safe) e nas reservas. Com a linha primeiro, o
  -- arrastar e a Sofia mexendo no mesmo atendimento se esperavam em cruz e o
  -- Postgres derrubava um deles (40P01). Uma trava de profissional só, sempre
  -- antes de qualquer linha.
  PERFORM private.trava_profissional(_professional_id);

  SELECT a.id, a.shop_id, a.status, a.starts_at, a.ends_at, a.professional_id
    INTO _apt
    FROM public.appointments a WHERE a.id = _appointment_id FOR UPDATE;
  -- autorização inteira de novo com a linha travada
  IF NOT FOUND OR _apt.shop_id IS DISTINCT FROM _shop
     OR NOT public.brizu_operador_da_agenda(_shop, _uid) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  IF _apt.status NOT IN ('pending', 'confirmed') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ESTADO_INVALIDO', 'status', _apt.status::text);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals p
     WHERE p.id = _professional_id AND p.shop_id = _shop AND p.active = true
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_INVALIDO');
  END IF;

  -- a duração é a do atendimento (não vem da tela)
  _ends := _starts_at + (_apt.ends_at - _apt.starts_at);
  IF _starts_at = _apt.starts_at AND _professional_id = _apt.professional_id THEN
    RETURN jsonb_build_object('ok', true, 'idempotente', true,
      'starts_at', _apt.starts_at, 'ends_at', _apt.ends_at, 'professional_id', _apt.professional_id);
  END IF;
  -- como book_appointment_admin: não agenda no passado
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DATA_INVALIDA');
  END IF;

  -- choque de horário: já sob a MESMA trava consultiva do profissional que
  -- book_appointment_admin usa (pega no início; reservas e movimentos se
  -- enfileiram)
  IF EXISTS (
    SELECT 1 FROM public.appointments o
     WHERE o.professional_id = _professional_id
       AND o.id <> _appointment_id
       AND o.status NOT IN ('canceled', 'no_show')
       AND tstzrange(o.starts_at, o.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_OCUPADO');
  END IF;
  -- horário segurado por uma reserva viva (pagamento online em andamento, de
  -- qualquer cliente): a equipe não move por cima; devolve até quando ela vale
  SELECT max(h.expires_at) INTO _hold_ate
    FROM public.appointment_holds AS h
   WHERE h.professional_id = _professional_id
     -- relógio de AGORA, não o do início da transação: depois de esperar a
     -- trava, a reserva pode ter vencido no meio (auditoria Codex, rodada 2)
     AND h.expires_at > clock_timestamp()
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)');
  IF _hold_ate IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_RESERVADO_PAGAMENTO', 'ate', _hold_ate);
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks b
     WHERE b.shop_id = _shop AND (b.professional_id IS NULL OR b.professional_id = _professional_id)
       AND (b.reason IS NULL OR left(b.reason, 5) <> 'gcal:')
       AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'BLOQUEADO');
  END IF;
  -- fora do expediente da loja: move só com a confirmação da equipe depois do
  -- aviso (F26, etapa 4, decisão E2)
  IF NOT coalesce(_confirmar_expediente, false)
     AND NOT private.brizu_no_expediente(_shop, _starts_at, _ends) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORA_DO_EXPEDIENTE');
  END IF;
  -- agenda do Google do profissional de destino: move por cima só com a
  -- confirmação da equipe depois do aviso (F26, etapa 3b, decisão E1)
  IF NOT coalesce(_confirmar_google, false) AND (EXISTS (
      SELECT 1 FROM public.calendar_busy_blocks AS g
       WHERE g.professional_id = _professional_id
         AND g.start_time < _ends AND g.end_time > _starts_at
    ) OR EXISTS (
      SELECT 1 FROM public.barber_schedule_blocks AS gb
       WHERE gb.professional_id = _professional_id
         AND left(gb.reason, 5) = 'gcal:'
         AND tstzrange(gb.starts_at, gb.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
    )) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONFLITO_GOOGLE');
  END IF;

  BEGIN
    UPDATE public.appointments
       SET starts_at = _starts_at, ends_at = _ends, professional_id = _professional_id
     WHERE id = _appointment_id;
  EXCEPTION
    -- última barreira: a restrição appointments_no_overlap
    WHEN exclusion_violation THEN
      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_OCUPADO');
  END;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_appointment_id, _shop, 'horario', _apt.status, _apt.status, _uid, 'equipe', NULL,
     jsonb_build_object(
       'de', jsonb_build_object('starts_at', _apt.starts_at, 'ends_at', _apt.ends_at,
                                'professional_id', _apt.professional_id),
       'para', jsonb_build_object('starts_at', _starts_at, 'ends_at', _ends,
                                  'professional_id', _professional_id)));

  RETURN jsonb_build_object('ok', true, 'idempotente', false,
    'starts_at', _starts_at, 'ends_at', _ends, 'professional_id', _professional_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean, boolean) TO authenticated;
COMMENT ON FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean, boolean) IS
  'Mover atendimento (arrastar na Agenda): operadores da loja; só em aberto; mesma duração; choque de horário, reserva de pagamento viva e bloqueio conferidos no banco com a trava do profissional; fora do expediente só com _confirmar_expediente e conflito com a agenda do Google só com _confirmar_google (avisos na tela); histórico.';

-- reschedule_appointment_safe (Sofia; assinatura e EXECUTE iguais)
CREATE OR REPLACE FUNCTION public.reschedule_appointment_safe(_appointment_id uuid, _professional_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone)
 RETURNS TABLE(ok boolean, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _shop uuid;
  _cur_prof uuid;
  _cur_ini timestamptz;
  _hold_ate timestamptz;
  _shop_agora uuid;
  _status_agora text;
  _prof_agora uuid;
  _ini_agora timestamptz;
  _is_service_role boolean := (current_setting('request.jwt.claims', true)::jsonb->>'role') = 'service_role';
BEGIN
  SELECT shop_id, professional_id, starts_at INTO _shop, _cur_prof, _cur_ini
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

  PERFORM private.trava_profissional(_professional_id);

  -- a linha relida e presa DEPOIS da trava do profissional (a mesma ordem de
  -- todas as funções da agenda): entre a leitura sem trava acima e aqui, outra
  -- operação pode ter cancelado ou encerrado o atendimento; a remarcação não o
  -- traz de volta (auditoria Codex da 20261124002310)
  SELECT a.shop_id, a.status::text, a.professional_id, a.starts_at
    INTO _shop_agora, _status_agora, _prof_agora, _ini_agora
    FROM public.appointments AS a
   WHERE a.id = _appointment_id
     FOR UPDATE;
  IF NOT FOUND OR _shop_agora IS DISTINCT FROM _shop THEN
    RETURN QUERY SELECT false, 'appointment_not_found'::text; RETURN;
  END IF;
  -- autorização de novo com a linha presa (como no mover): quem saiu da
  -- equipe durante a espera da trava não grava (auditoria Codex, rodada 4)
  IF NOT _is_service_role AND NOT public.is_shop_member(_shop) THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  IF _status_agora NOT IN ('pending', 'confirmed') THEN
    RETURN QUERY SELECT false, 'already_closed'::text; RETURN;
  END IF;
  -- outra operação moveu o atendimento (profissional ou horário) entre a
  -- leitura e a trava: aplicar esta remarcação desfaria aquela sem ninguém
  -- ver. Quem pediu confere de novo e tenta outra vez (auditoria Codex,
  -- rodada 3); sem segunda trava de profissional
  IF _prof_agora IS DISTINCT FROM _cur_prof OR _ini_agora IS DISTINCT FROM _cur_ini THEN
    RETURN QUERY SELECT false, 'try_again'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
     WHERE (professional_id = _professional_id
            OR (professional_id IS NULL AND shop_id = _shop)) -- bloqueio da loja inteira (feriado)
       AND (reason IS NULL OR left(reason, 5) <> 'gcal:')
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

  -- horário segurado por uma reserva viva (pagamento online em andamento, de
  -- qualquer cliente): a equipe e a Sofia não remarcam por cima (F26, etapa
  -- 3a, decisão E1); quem chama busca até quando a reserva vale
  SELECT max(h.expires_at) INTO _hold_ate
    FROM public.appointment_holds AS h
   WHERE h.professional_id = _professional_id
     -- relógio de AGORA, não o do início da transação: depois de esperar a
     -- trava, a reserva pode ter vencido no meio (auditoria Codex, rodada 2)
     AND h.expires_at > clock_timestamp()
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)');
  IF _hold_ate IS NOT NULL THEN
    RETURN QUERY SELECT false, 'horario_reservado_pagamento'::text; RETURN;
  END IF;

  -- fora do expediente da loja: a Sofia nunca remarca para lá (só a equipe,
  -- confirmando na tela; F26, etapa 4, decisão E2)
  IF NOT private.brizu_no_expediente(_shop, _starts_at, _ends_at) THEN
    RETURN QUERY SELECT false, 'fora_do_expediente'::text; RETURN;
  END IF;

  -- agenda do Google do profissional: a Sofia nunca marca por cima (só a
  -- equipe, confirmando na tela; F26, etapa 3b, decisão E1)
  IF (EXISTS (
      SELECT 1 FROM public.calendar_busy_blocks AS g
       WHERE g.professional_id = _professional_id
         AND g.start_time < _ends_at AND g.end_time > _starts_at
    ) OR EXISTS (
      SELECT 1 FROM public.barber_schedule_blocks AS gb
       WHERE gb.professional_id = _professional_id
         AND left(gb.reason, 5) = 'gcal:'
         AND tstzrange(gb.starts_at, gb.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
    )) THEN
    RETURN QUERY SELECT false, 'conflito_google'::text; RETURN;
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
  -- impasse de travas (40P01): tentar de novo resolve (antes era internal_error)
  WHEN deadlock_detected THEN
    RETURN QUERY SELECT false, 'try_again'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, 'internal_error'::text;
END;
$function$;

COMMIT;
