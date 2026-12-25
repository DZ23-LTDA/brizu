-- R64: com o plano vencido, o que já estava marcado ou aberto pode ser encerrado. Só reduz ou conclui: criar continua
-- recusado (a escrita das tabelas e a agenda já exigem plano), então o que existe é de antes do vencimento.
-- Suspensão e bloqueio pela plataforma são mais duros e ficam de fora das exceções.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION private.brizu_so_vencido(_shop_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.shops s CROSS JOIN LATERAL private.brizu_plano_acesso(s.id) a
     WHERE s.id = _shop_id AND a.access = 'RESTRICTED' AND s.suspensa_em IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.subscription_overrides o
                        WHERE o.shop_id = s.id AND o.active AND o.action IN ('cancel', 'block')
                          AND (o.expires_at IS NULL OR o.expires_at > now())))
$$;
CREATE FUNCTION private.brizu_pode_encerrar(_shop_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$ SELECT coalesce(private.brizu_loja_aceita_escrita(_shop_id), false) OR private.brizu_so_vencido(_shop_id) $$;
-- plano em dia: sem limite. Vencido: 30 dias a partir de hoje ou a data em que já estava, o que for mais tarde
CREATE FUNCTION private.brizu_limite_para_remarcar(_shop_id uuid, _estava timestamptz) RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
  SELECT CASE WHEN private.brizu_so_vencido(_shop_id) THEN greatest(now() + interval '30 days', _estava)
              ELSE 'infinity'::timestamptz END
$$;
REVOKE ALL ON FUNCTION private.brizu_so_vencido(uuid), private.brizu_pode_encerrar(uuid),
  private.brizu_limite_para_remarcar(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_mudar_status_atendimento(_appointment_id uuid, _status text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _operador boolean;
  _profissional boolean;
  _atual public.appointment_status;
  _chegou_em timestamptz;
  _inicio timestamptz;
  -- quanto o profissional espera depois do início antes de poder marcar a falta (a recepção não espera)
  _tolerancia_da_falta constant interval := interval '15 minutes';
  _shop_travada uuid;
  _preco numeric;
  _percent integer;
  _evento jsonb;
  _idempotente boolean;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _status IS NULL OR _status NOT IN ('confirmed', 'pending', 'no_show') THEN
    -- cancelar: cancel_appointment; concluir: complete_appointment_with_consumption
    RETURN jsonb_build_object('ok', false, 'code', 'STATUS_INVALIDO');
  END IF;

  -- 1ª leitura sem trava, só para autorizar (quem não tem acesso não trava a
  -- linha de ninguém), como cancel_appointment
  SELECT a.shop_id INTO _shop FROM public.appointments a WHERE a.id = _appointment_id;
  _operador := public.brizu_operador_da_agenda(_shop, _uid);
  _profissional := NOT _operador AND public.brizu_profissional_do_atendimento(_appointment_id, _uid);
  -- profissional: confirmar e marcar falta no PRÓPRIO atendimento (20261124002980); voltar a
  -- pendente segue só do operador
  IF _shop IS NULL OR NOT (_operador OR (_profissional AND _status IN ('confirmed', 'no_show'))) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  -- loja em modo leitura (plano vencido): a política restritiva dz23_write_gate
  -- barrava a escrita pela API; esta função passa por cima da RLS, então confere
  -- a mesma regra
  IF private.brizu_pode_encerrar(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;

  -- autorizado: trava a linha e decide a transição com o status vigente
  SELECT a.status, a.checked_in_at, a.shop_id, coalesce(a.price, 0), a.starts_at
    INTO _atual, _chegou_em, _shop_travada, _preco, _inicio
    FROM public.appointments a WHERE a.id = _appointment_id FOR UPDATE;
  -- autorização INTEIRA de novo com a linha travada (cada comando enxerga o que
  -- foi gravado enquanto esperava a trava): apagado, movido de loja ou de
  -- profissional, membro removido ou papel trocado no meio (DeepSeek r2, Codex r3)
  IF NOT FOUND OR _shop_travada IS DISTINCT FROM _shop
     OR NOT (public.brizu_operador_da_agenda(_shop, _uid)
             OR (_status IN ('confirmed', 'no_show')
                 AND public.brizu_profissional_do_atendimento(_appointment_id, _uid))) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF private.brizu_pode_encerrar(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  -- cliente que já chegou (check-in) não vira falta nem volta a pendente
  -- (achado ALTO do Codex): o atendimento segue para concluir ou cancelar. Vale
  -- também na repetição: falta antiga com chegada registrada não ganha evento de
  -- cobrança (DeepSeek, rodada 5)
  IF _chegou_em IS NOT NULL AND _status IN ('pending', 'no_show') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_CHEGOU', 'status', _atual::text);
  END IF;
  -- A6: a falta do PROFISSIONAL (o operador segue como antes) só 15 min depois do horário marcado, e nunca de
  -- novo numa falta que a gerência já desfez: a falta gera cobrança prevista, então quem a marca sozinho
  -- não a faz antes do cliente poder faltar nem reabre o que a gerência dispensou (Codex, rodada 1)
  IF _status = 'no_show' AND NOT public.brizu_operador_da_agenda(_shop, _uid) THEN
    IF _inicio + _tolerancia_da_falta > now() THEN
      RETURN jsonb_build_object('ok', false, 'code', 'AINDA_NAO_COMECOU', 'status', _atual::text);
    END IF;
    IF EXISTS (SELECT 1 FROM public.barber_no_show_events e
                WHERE e.appointment_id = _appointment_id AND e.desfeita_em IS NOT NULL) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'FALTA_DESFEITA', 'status', _atual::text);
    END IF;
  END IF;
  _idempotente := _atual::text = _status;
  IF NOT _idempotente THEN
    IF NOT (
         (_status = 'confirmed' AND _atual = 'pending')
      OR (_status = 'pending' AND _atual = 'confirmed')
      OR (_status = 'no_show' AND _atual IN ('pending', 'confirmed'))
    ) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'ESTADO_INVALIDO', 'status', _atual::text);
    END IF;

    -- 'equipe': Agenda ou Hoje (as duas telas usam o mesmo servidor)
    PERFORM set_config('brizu.origem_status', 'equipe', true);
    PERFORM set_config('brizu.origem_status_tx', txid_current()::text, true);
    UPDATE public.appointments SET status = _status::public.appointment_status
     WHERE id = _appointment_id AND status = _atual;
    PERFORM set_config('brizu.origem_status', '', true);
    PERFORM set_config('brizu.origem_status_tx', '', true);
  END IF;

  IF _status <> 'no_show' THEN
    RETURN jsonb_build_object('ok', true, 'status', _status, 'idempotente', _idempotente);
  END IF;

  -- FALTA: o evento de cobrança é gravado NESTA transação (achado ALTO do Codex,
  -- rodada 4; opção B do orquestrador): falta e evento existem juntos ou nenhum
  -- dos dois. Também na repetição (falta marcada pelo caminho antigo, sem evento:
  -- grava agora; já registrada: devolve a gravada). Preço e percentual lidos com as
  -- MESMAS travas de brizu_gravar_evento_de_falta (atendimento já travado acima;
  -- trava consultiva da loja + política FOR SHARE), e o valor pela regra única.
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-politica-falta:' || _shop::text, 0));
  SELECT CASE WHEN p.enabled THEN coalesce(p.no_show_percent, 0) ELSE 0 END
    INTO _percent
    FROM public.barber_cancellation_policies p
   WHERE p.shop_id = _shop
   FOR SHARE;
  IF NOT FOUND THEN
    _percent := 0;
  END IF;
  _evento := public.brizu_gravar_evento_de_falta(
    _appointment_id, _preco, _percent, public.brizu_valor_da_falta(_preco, _percent), NULL);
  IF coalesce((_evento ->> 'ok')::boolean, false) IS NOT TRUE THEN
    -- não deve acontecer (mesma transação, linha travada); se acontecer, desfaz
    -- também a troca de status: nunca falta sem evento
    RAISE EXCEPTION 'falta sem evento de cobrança: %', coalesce(_evento ->> 'code', '?')
      USING ERRCODE = 'P0001';
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', _status, 'idempotente', _idempotente,
    'event_id', _evento ->> 'event_id',
    'charge_amount', (_evento ->> 'charge_amount')::numeric);
END;
$function$;

CREATE OR REPLACE FUNCTION public.brizu_checkin_atendimento(_appointment_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _shop_travada uuid;
  _operador boolean;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  SELECT a.shop_id INTO _shop FROM public.appointments a WHERE a.id = _appointment_id;
  _operador := public.brizu_operador_da_agenda(_shop, _uid);
  IF _shop IS NULL OR NOT (
       _operador OR public.brizu_profissional_do_atendimento(_appointment_id, _uid)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  -- loja em modo leitura: a mesma regra da política dz23_write_gate
  IF private.brizu_pode_encerrar(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  -- trava e autoriza de novo por inteiro (movido de loja ou de profissional,
  -- membro removido ou papel trocado no meio; DeepSeek r2, Codex r3)
  SELECT a.shop_id INTO _shop_travada FROM public.appointments a
   WHERE a.id = _appointment_id FOR UPDATE;
  IF NOT FOUND OR _shop_travada IS DISTINCT FROM _shop
     OR NOT (public.brizu_operador_da_agenda(_shop, _uid)
             OR public.brizu_profissional_do_atendimento(_appointment_id, _uid)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF private.brizu_pode_encerrar(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  RETURN public.brizu_fazer_checkin(_appointment_id, 'checkin_equipe');
END;
$function$;

CREATE OR REPLACE FUNCTION public.brizu_desfazer_chegada(_appointment_id uuid, _motivo text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _apt record;
  _antes public.appointment_status;
  _quando timestamptz;
  _volta public.appointment_status;
  _aviso_antes text;
  _motivo_limpo text := btrim(coalesce(_motivo, ''));
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  SELECT a.shop_id INTO _shop FROM public.appointments a WHERE a.id = _appointment_id;
  IF _shop IS NULL OR public.brizu_gerencia_da_loja(_shop, _uid) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF length(_motivo_limpo) < 3 OR length(_motivo_limpo) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MOTIVO_OBRIGATORIO');
  END IF;
  IF private.brizu_pode_encerrar(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;

  -- trava e autoriza de novo por inteiro
  SELECT a.id, a.shop_id, a.status, a.checked_in_at
    INTO _apt
    FROM public.appointments a WHERE a.id = _appointment_id FOR UPDATE;
  IF NOT FOUND OR _apt.shop_id IS DISTINCT FROM _shop
     OR public.brizu_gerencia_da_loja(_shop, _uid) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF private.brizu_pode_encerrar(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  -- encerrado primeiro: um atendimento fechado nunca responde "já desfeita"
  IF _apt.status NOT IN ('pending', 'confirmed') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ENCERRADO', 'status', _apt.status::text);
  END IF;
  IF _apt.checked_in_at IS NULL THEN
    -- repetir é idempotente
    RETURN jsonb_build_object('ok', true, 'ja_desfeita', true, 'status', _apt.status::text);
  END IF;

  -- o status de antes da chegada: o do último evento 'checkin' do histórico. Só
  -- volta a pendente quando a chegada confirmou um pendente (e ele segue
  -- confirmado); sem o evento (chegada antiga), o status fica como está
  SELECT h.de, h.criado_em INTO _antes, _quando
    FROM public.appointment_status_history h
   WHERE h.appointment_id = _appointment_id AND h.evento = 'checkin'
   ORDER BY h.criado_em DESC
   LIMIT 1;
  -- só quando nada mudou o status DEPOIS da chegada (auditoria, rodada 2): uma
  -- confirmação posterior da loja ou do cliente fica
  _volta := CASE WHEN _antes = 'pending' AND _apt.status = 'confirmed'
                      AND NOT EXISTS (SELECT 1 FROM public.appointment_status_history h2
                                       WHERE h2.appointment_id = _appointment_id
                                         AND h2.evento = 'status' AND h2.criado_em > _quando)
                 THEN 'pending'::public.appointment_status ELSE _apt.status END;

  IF _volta IS DISTINCT FROM _apt.status THEN
    -- volta de status sem avisar o cliente (não é uma decisão nova da loja) e com
    -- a origem 'equipe' no histórico do status
    _aviso_antes := coalesce(current_setting('brizu.avisar_cliente', true), '');
    PERFORM set_config('brizu.avisar_cliente', 'off', true);
    PERFORM set_config('brizu.origem_status', 'equipe', true);
    PERFORM set_config('brizu.origem_status_tx', txid_current()::text, true);
    UPDATE public.appointments SET checked_in_at = NULL, status = _volta WHERE id = _appointment_id;
    PERFORM set_config('brizu.origem_status', '', true);
    PERFORM set_config('brizu.origem_status_tx', '', true);
    PERFORM set_config('brizu.avisar_cliente', _aviso_antes, true);
  ELSE
    UPDATE public.appointments SET checked_in_at = NULL WHERE id = _appointment_id;
  END IF;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_appointment_id, _shop, 'desfazer_chegada', _apt.status, _volta, _uid, 'equipe',
     _motivo_limpo, jsonb_build_object('chegada_desfeita', _apt.checked_in_at));

  RETURN jsonb_build_object('ok', true, 'ja_desfeita', false, 'status', _volta::text);
END;
$function$;

CREATE OR REPLACE FUNCTION public.brizu_mover_atendimento(_appointment_id uuid, _professional_id uuid, _starts_at timestamp with time zone, _confirmar_google boolean DEFAULT false, _confirmar_expediente boolean DEFAULT false)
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
  IF private.brizu_pode_encerrar(_shop) IS NOT TRUE THEN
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

  SELECT a.id, a.shop_id, a.status, a.starts_at, a.ends_at, a.professional_id, a.service_id
    INTO _apt
    FROM public.appointments a WHERE a.id = _appointment_id FOR UPDATE;
  -- autorização inteira de novo com a linha travada
  IF NOT FOUND OR _apt.shop_id IS DISTINCT FROM _shop
     OR NOT public.brizu_operador_da_agenda(_shop, _uid) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF private.brizu_pode_encerrar(_shop) IS NOT TRUE THEN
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
  -- A1b: trocar o PROFISSIONAL só para quem atende o serviço do atendimento: a mesma regra das reservas
  -- (book_appointment_guest/whatsapp: professional_services liga o profissional ao serviço; sem vínculo é
  -- professional_service_mismatch). Vale para o arrastar também (appointments.service_id é NOT NULL).
  IF _professional_id IS DISTINCT FROM _apt.professional_id
     AND NOT EXISTS (
       SELECT 1 FROM public.professional_services ps
        WHERE ps.shop_id = _shop AND ps.professional_id = _professional_id
          AND ps.service_id = _apt.service_id
     ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_NAO_ATENDE');
  END IF;
  -- como book_appointment_admin: não agenda no passado
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DATA_INVALIDA');
  END IF;

  IF _starts_at > private.brizu_limite_para_remarcar(_shop, _apt.starts_at) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LIMITE_DO_MODO_DE_LEITURA');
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

CREATE OR REPLACE FUNCTION public.dz23_cancel_comanda(_shop_id uuid, _comanda_id uuid)
 RETURNS TABLE(ok boolean, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _status text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_staff(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- loja em modo somente leitura (plano vencido ou suspenso): nada muda, como nas
  -- outras RPCs de escrita (dz23_record_cash_entry)
  IF NOT private.brizu_pode_encerrar(_shop_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop_is_read_only';
  END IF;

  SELECT c.status INTO _status
    FROM public.comandas AS c
   WHERE c.id = _comanda_id AND c.shop_id = _shop_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'comanda_nao_encontrada'::text;
    RETURN;
  END IF;
  IF _status <> 'open' THEN
    RETURN QUERY SELECT false, 'comanda_nao_esta_aberta'::text;
    RETURN;
  END IF;

  UPDATE public.comandas
     SET status = 'canceled',
         closed_at = statement_timestamp(),
         updated_at = statement_timestamp()
   WHERE id = _comanda_id AND shop_id = _shop_id;
  RETURN QUERY SELECT true, NULL::text;
END;
$function$;

CREATE OR REPLACE FUNCTION public.dz23_remove_comanda_item(_shop_id uuid, _item_id uuid)
 RETURNS TABLE(ok boolean, total_cents integer, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _comanda_id uuid;
  _status text;
  _total integer;
  _apagados integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_staff(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- loja em modo somente leitura (plano vencido ou suspenso): nada muda, como nas
  -- outras RPCs de escrita (dz23_record_cash_entry)
  IF NOT private.brizu_pode_encerrar(_shop_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop_is_read_only';
  END IF;

  SELECT item.comanda_id
    INTO _comanda_id
    FROM public.comanda_items AS item
   WHERE item.id = _item_id AND item.shop_id = _shop_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 'item_nao_encontrado'::text;
    RETURN;
  END IF;

  SELECT comanda.status
    INTO _status
    FROM public.comandas AS comanda
   WHERE comanda.id = _comanda_id AND comanda.shop_id = _shop_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 'comanda_nao_encontrada'::text;
    RETURN;
  END IF;
  IF _status <> 'open' THEN
    RETURN QUERY SELECT false, 0, 'comanda_nao_esta_aberta'::text;
    RETURN;
  END IF;

  DELETE FROM public.comanda_items
   WHERE id = _item_id AND shop_id = _shop_id;
  GET DIAGNOSTICS _apagados = ROW_COUNT;
  -- outra sessão tirou o mesmo item entre a leitura e o DELETE: não diz que tirou
  IF _apagados = 0 THEN
    RETURN QUERY SELECT false, 0, 'item_nao_encontrado'::text;
    RETURN;
  END IF;

  SELECT comanda.total_cents
    INTO _total
    FROM public.comandas AS comanda
   WHERE comanda.id = _comanda_id AND comanda.shop_id = _shop_id;
  RETURN QUERY SELECT true, coalesce(_total, 0), NULL::text;
END;
$function$;

CREATE OR REPLACE FUNCTION public.brizu_abrir_comanda_do_atendimento(_shop_id uuid, _appointment_id uuid)
 RETURNS TABLE(ok boolean, comanda_id uuid, situacao text, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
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
  IF NOT private.brizu_pode_encerrar(_shop_id) THEN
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
$function$;

-- sem o valor final, o atendimento "a partir de" ou "a combinar" não conclui
CREATE OR REPLACE FUNCTION public.brizu_confirmar_preco_do_atendimento(_appointment_id uuid, _preco numeric)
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
  IF NOT private.brizu_pode_encerrar(_shop) THEN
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

CREATE OR REPLACE FUNCTION private.brizu_remarcar_nucleo(_appointment_id uuid, _starts_at timestamp with time zone, _shop uuid, _prof uuid, _uid uuid, _link text)
 RETURNS TABLE(ok boolean, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  -- plano da loja: o cliente logado pela regra estreita (dz23_can_write lê
  -- dz23_plan_state, que não devolve linha para o cliente, e o barrava mesmo na
  -- loja ativa; 20261124002570); o link roda como servidor (dz23_can_write
  -- libera) e tem o plano conferido abaixo, com o motivo próprio
  IF _link IS NULL AND private.brizu_pode_encerrar(_shop) IS NOT TRUE THEN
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

  IF _starts_at > private.brizu_limite_para_remarcar(_shop, _apt.starts_at) THEN
    RETURN QUERY SELECT false, 'prazo_maximo'::text; RETURN;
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
       AND h.closes_at IS NOT NULL
       AND NOT (floor(extract(epoch FROM h.closes_at) / 60) = floor(extract(epoch FROM h.opens_at) / 60)
            AND floor(extract(epoch FROM h.closes_at) / 60) <> 0);   -- uma linha por loja e dia (business_hours_shop_id_weekday_key)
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
$function$;

CREATE OR REPLACE FUNCTION public.reschedule_appointment_authorized(_appointment_id uuid, _starts_at timestamp with time zone)
 RETURNS TABLE(ok boolean, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  -- loja/plano somente leitura: nem o cliente grava (como a gerência). Pelo
  -- plano da loja (private.brizu_loja_aceita_escrita), não por dz23_can_write:
  -- aquela lê dz23_plan_state, que não devolve linha para o cliente, e barrava
  -- todo cliente com "shop_read_only" mesmo na loja ativa (20261124002570)
  IF private.brizu_pode_encerrar(_shop) IS NOT TRUE THEN
    RETURN QUERY SELECT false, 'shop_read_only'::text; RETURN;
  END IF;

  -- o resto (travas, expediente, choque, histórico) é o miolo que o link usa
  RETURN QUERY SELECT * FROM private.brizu_remarcar_nucleo(
    _appointment_id, _starts_at, _shop, _prof, _uid, NULL);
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
  _cur_ini timestamptz;
  _hold_ate timestamptz;
  _shop_agora uuid;
  _status_agora text;
  _prof_agora uuid;
  _ini_agora timestamptz;
  -- 2450: fechado na dúvida (sem claims ou sem "role" é falso, nunca nulo; o
  -- nulo pulava a conferência de vínculo), como na book_appointment_admin
  _is_service_role boolean := coalesce(auth.role(), '') = 'service_role';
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

  -- loja somente leitura (a regra do gatilho brizu_agenda_exige_plano, que
  -- continua sendo a garantia): a mensagem certa antes de esperar a trava
  IF NOT (private.brizu_recurso_liberado(_shop, 'agenda') OR private.brizu_so_vencido(_shop)) THEN
    RETURN QUERY SELECT false, 'shop_read_only'::text; RETURN;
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
  -- o plano pode ter vencido durante a espera da trava
  IF NOT (private.brizu_recurso_liberado(_shop, 'agenda') OR private.brizu_so_vencido(_shop)) THEN
    RETURN QUERY SELECT false, 'shop_read_only'::text; RETURN;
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

  IF _starts_at > private.brizu_limite_para_remarcar(_shop, _ini_agora) THEN
    RETURN QUERY SELECT false, 'prazo_maximo'::text; RETURN;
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
  -- loja sem o recurso 'agenda' (somente leitura): o gatilho
  -- brizu_agenda_exige_plano recusou o UPDATE (20261124002450)
  WHEN raise_exception THEN
    IF SQLERRM = 'plan_no_agenda' THEN
      RETURN QUERY SELECT false, 'shop_read_only'::text;
    ELSE
      RETURN QUERY SELECT false, 'internal_error'::text;
    END IF;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, 'internal_error'::text;
END;
$function$;

CREATE OR REPLACE FUNCTION public.brizu_confirmar_presenca_do_cliente(_appointment_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  a record;
  v record;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN 'nao_encontrado';
  END IF;
  -- 1) posse SEM travar: quem não é dono não segura a linha de ninguém (nem pela espera)
  SELECT x.shop_id, x.client_id, x.agendado_por
    INTO a
    FROM public.appointments x
   WHERE x.id = _appointment_id;
  IF NOT FOUND OR NOT public.eh_agendamento_do_usuario(a.client_id, a.agendado_por) THEN
    RETURN 'nao_encontrado';
  END IF;
  -- 2) provada a posse, trava a linha e lê o estado de verdade: toque duplo e duas abas dão uma
  --    só confirmação
  SELECT x.status, x.starts_at, x.client_confirmed_at
    INTO v
    FROM public.appointments x
   WHERE x.id = _appointment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'nao_encontrado';
  END IF;
  IF v.status NOT IN ('pending', 'confirmed') OR v.starts_at <= now() THEN
    RETURN 'encerrado';
  END IF;
  IF v.client_confirmed_at IS NOT NULL THEN
    RETURN 'ja_confirmada';
  END IF;
  -- loja em modo somente leitura (plano vencido): não grava, como as demais ações do cliente. Pelo
  -- plano da loja (private.brizu_loja_aceita_escrita, como a remarcação da 20261124002570), NÃO por
  -- dz23_can_write: aquela lê dz23_plan_state, que não devolve linha para o cliente, e barraria
  -- todo cliente mesmo na loja ativa
  IF private.brizu_pode_encerrar(a.shop_id) IS NOT TRUE THEN
    RETURN 'somente_leitura';
  END IF;
  UPDATE public.appointments SET client_confirmed_at = now() WHERE id = _appointment_id;
  RETURN 'confirmada';
END $function$;

CREATE OR REPLACE FUNCTION private.brizu_motivo_para_nao_cancelar(_appointment_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _a record;
BEGIN
  SELECT a.shop_id, a.starts_at INTO _a FROM public.appointments a WHERE a.id = _appointment_id;
  IF _a.starts_at <= now() THEN
    RETURN 'iniciado';
  END IF;
  IF private.brizu_pode_encerrar(_a.shop_id) IS NOT TRUE THEN
    RETURN 'loja_indisponivel';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.customer_payments p
     WHERE p.appointment_id = _appointment_id AND p.provider <> 'LOCAL'
       AND p.status IN ('PENDING', 'PROCESSING', 'PAID', 'PARTIALLY_REFUNDED')
  ) THEN
    RETURN 'pago_online';
  END IF;
  -- a mesma conta que o app mostra ao cliente logado
  IF (SELECT c.cobra FROM public.politica_de_cancelamento_do_agendamento(_appointment_id) c) THEN
    RETURN 'janela';
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION private.brizu_agenda_exige_plano()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  -- Rotinas do próprio banco (migração, cron, testes SQL): conexão direta como
  -- postgres/supabase_admin e SEM papel da API. Toda chamada que vem pela API
  -- (anon, authenticated, service_role — inclusive a Sofia) passa pela regra.
  -- O app não conecta direto no banco como postgres (só via API).
  IF session_user IN ('postgres', 'supabase_admin')
     AND coalesce(auth.role(), '') NOT IN ('anon', 'authenticated', 'service_role') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at
     AND NEW.ends_at IS NOT DISTINCT FROM OLD.ends_at
     AND NEW.professional_id IS NOT DISTINCT FROM OLD.professional_id
     AND NEW.shop_id IS NOT DISTINCT FROM OLD.shop_id THEN
    RETURN NEW;
  END IF;
  -- plano vencido: o que já estava marcado muda de horário ou de profissional, dentro do limite; nada mais
  IF TG_OP = 'UPDATE' AND NEW.shop_id = OLD.shop_id AND OLD.status IN ('pending', 'confirmed')
     AND NEW.service_id IS NOT DISTINCT FROM OLD.service_id AND NEW.client_id IS NOT DISTINCT FROM OLD.client_id
     AND NEW.ends_at - NEW.starts_at = OLD.ends_at - OLD.starts_at
     AND NEW.starts_at <= private.brizu_limite_para_remarcar(NEW.shop_id, OLD.starts_at)
     AND private.brizu_so_vencido(NEW.shop_id) THEN
    RETURN NEW;
  END IF;
  IF NOT private.brizu_recurso_liberado(NEW.shop_id, 'agenda') THEN
    RAISE EXCEPTION 'plan_no_agenda'
      USING ERRCODE = 'P0001',
            HINT = 'Loja sem plano pago nem teste ativo (Vitrine): sem agendamento.';
  END IF;
  RETURN NEW;
END;
$function$;

-- a sessão de um pacote que o cliente já pagou
CREATE OR REPLACE FUNCTION public.consume_package_session(_client_package_id uuid)
 RETURNS TABLE(ok boolean, sessions_left integer, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _row public.client_packages%ROWTYPE;
  _shop uuid;
  _uid uuid := auth.uid();
  -- servidor: o JWT de service_role, ou rotina do próprio banco (conexão direta
  -- como postgres/supabase_admin SEM papel da API: migração, cron, testes). Uma
  -- requisição com JWT de usuário (anon/authenticated) nunca passa como servidor,
  -- mesmo que a API conecte como postgres (auditoria, rodada 2)
  -- (rodada 3: sinal positivo, nunca falha aberta: sem JWT NENHUM, não claims
  -- vazias nem sem papel)
  _servidor boolean := coalesce(auth.role(), '') = 'service_role'
                       OR (session_user IN ('supabase_admin', 'postgres')
                           AND nullif(current_setting('request.jwt.claims', true), '') IS NULL
                           AND nullif(current_setting('request.jwt.claim.role', true), '') IS NULL);
BEGIN
  IF NOT _servidor THEN
    IF _uid IS NULL THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
    SELECT cp.shop_id INTO _shop FROM public.client_packages cp WHERE cp.id = _client_package_id;
    IF _shop IS NULL THEN
      RETURN QUERY SELECT false, 0, 'not_found'::text; RETURN;
    END IF;
    IF public.brizu_operador_da_agenda(_shop, _uid) IS NOT TRUE THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
    IF private.brizu_pode_encerrar(_shop) IS NOT TRUE THEN
      RETURN QUERY SELECT false, 0, 'read_only'::text; RETURN;
    END IF;
  END IF;

  SELECT * INTO _row FROM public.client_packages WHERE id = _client_package_id FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT false, 0, 'not_found'::text; RETURN; END IF;
  -- de novo com o pacote travado, TUDO o que pode ter mudado enquanto esperava a
  -- trava (auditoria, rodada 1): papel trocado ou membro removido, e a loja que
  -- entrou em modo leitura
  IF NOT _servidor THEN
    IF _row.shop_id IS DISTINCT FROM _shop OR public.brizu_operador_da_agenda(_shop, _uid) IS NOT TRUE THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
    IF private.brizu_pode_encerrar(_shop) IS NOT TRUE THEN
      RETURN QUERY SELECT false, 0, 'read_only'::text; RETURN;
    END IF;
  END IF;
  IF _row.status <> 'active' THEN RETURN QUERY SELECT false, 0, 'not_active'::text; RETURN; END IF;
  -- vencimento pelo relógio de AGORA, lido depois da trava: now() fica parado no
  -- início da transação, e quem esperou a trava gastaria sessão de pacote já
  -- vencido (auditoria, rodada 1)
  IF _row.expires_at IS NOT NULL AND _row.expires_at < clock_timestamp() THEN
    UPDATE public.client_packages SET status = 'expired' WHERE id = _client_package_id;
    RETURN QUERY SELECT false, 0, 'expired'::text; RETURN;
  END IF;
  IF _row.sessions_used >= _row.total_sessions THEN
    UPDATE public.client_packages SET status = 'depleted' WHERE id = _client_package_id AND status = 'active';
    RETURN QUERY SELECT false, 0, 'depleted'::text; RETURN;
  END IF;
  UPDATE public.client_packages
     SET sessions_used = sessions_used + 1,
         status = CASE WHEN sessions_used + 1 >= total_sessions THEN 'depleted' ELSE status END
   WHERE id = _client_package_id;
  RETURN QUERY SELECT true, (_row.total_sessions - _row.sessions_used - 1), NULL::text;
END;
$function$;

GRANT EXECUTE ON FUNCTION private.brizu_pode_encerrar(uuid) TO authenticated;

-- a conclusão do atendimento é gravada pelo servidor, que pergunta antes com a sessão de quem pediu. Vale para todo membro:
-- o profissional conclui o próprio atendimento, e quem confere se é dele é papelNoAtendimento, no servidor
CREATE FUNCTION public.brizu_pode_encerrar(_shop_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$ SELECT auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid()) AND private.brizu_pode_encerrar(_shop_id) $$;
REVOKE ALL ON FUNCTION public.brizu_pode_encerrar(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_pode_encerrar(uuid) TO authenticated;

-- item em comanda que já está aberta: o cliente na cadeira é cobrado certo
DROP POLICY dz23_write_gate ON public.comanda_items;
CREATE POLICY dz23_write_gate ON public.comanda_items AS RESTRICTIVE TO authenticated
  USING (true)
  WITH CHECK (public.dz23_can_write(shop_id) OR (private.brizu_pode_encerrar(shop_id) AND EXISTS (
    SELECT 1 FROM public.comandas c WHERE c.id = comanda_id AND c.shop_id = comanda_items.shop_id AND c.status = 'open')));

-- desativar alguém só reduz; cadastrar, reativar e editar continuam exigindo plano
DROP POLICY dz23_write_gate ON public.professionals;
CREATE POLICY dz23_write_gate ON public.professionals AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.dz23_can_write(shop_id));
CREATE POLICY dz23_write_gate_update ON public.professionals AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (true)
  WITH CHECK (public.dz23_can_write(shop_id) OR (NOT active AND private.brizu_pode_encerrar(shop_id)));
CREATE FUNCTION private.brizu_vencido_so_desativa() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $$
BEGIN
  IF current_user = 'authenticated' AND NOT public.dz23_can_write(NEW.shop_id)
     AND to_jsonb(NEW) - 'active' - 'updated_at' IS DISTINCT FROM to_jsonb(OLD) - 'active' - 'updated_at' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop_is_read_only';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_vencido_so_desativa() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_vencido_so_desativa BEFORE UPDATE ON public.professionals
  FOR EACH ROW EXECUTE FUNCTION private.brizu_vencido_so_desativa();

-- a mesma regra na função que a tela Profissionais usa (20261124003388)
CREATE OR REPLACE FUNCTION public.brizu_ativar_profissional(_shop_id uuid, _professional_id uuid, _ativo boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ativo boolean;
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_manager(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _ativo IS NULL THEN
    RAISE EXCEPTION 'invalid state' USING ERRCODE = '22023';
  END IF;
  -- primeiro a linha, depois a trava da loja: a mesma ordem de um UPDATE direto (o Postgres trava a linha antes
  -- do gatilho). Na ordem contrária, a dona editando o mesmo profissional daria impasse (deadlock)
  SELECT p.active INTO v_ativo
    FROM public.professionals p
   WHERE p.id = _professional_id AND p.shop_id = _shop_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- a trava que os gatilhos de professionals tomam em toda gravação da loja
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('barber-onboarding:' || _shop_id::text, 0));

  -- conferido com a trava na mão: o papel ou o plano podem ter caído durante a espera
  IF public.is_shop_manager(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- plano vencido: desativar ainda pode (só reduz); reativar, não. Suspensão recusa os dois
  IF public.dz23_can_write(_shop_id) IS NOT TRUE AND (_ativo OR private.brizu_pode_encerrar(_shop_id) IS NOT TRUE) THEN
    RAISE EXCEPTION 'LOJA_SOMENTE_LEITURA' USING ERRCODE = '42501';
  END IF;

  IF v_ativo IS NOT DISTINCT FROM _ativo THEN RETURN; END IF;

  IF _ativo AND public.dz23_within_professional_limit(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'LIMITE_DE_PROFISSIONAIS' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.professionals
     SET active = _ativo
   WHERE id = _professional_id AND shop_id = _shop_id;
END
$$;

COMMIT;
