-- Intervalo mínimo entre sessões do mesmo pacote (item 1.702).
-- Dias de calendário no fuso do estabelecimento, contra a sessão anterior e a seguinte. Sem número no pacote, não há
-- regra. Cancelamento e falta não contam. A equipe é avisada e só grava confirmando; o cliente que remarca cedo demais
-- é recusado com a primeira data possível.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para, em vez de apagar outra entrega
CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

ALTER TABLE public.service_packages
  ADD COLUMN intervalo_minimo_dias integer
  CONSTRAINT service_packages_intervalo_minimo CHECK (intervalo_minimo_dias BETWEEN 1 AND 365);
COMMENT ON COLUMN public.service_packages.intervalo_minimo_dias IS
  'Dias mínimos entre duas sessões deste pacote. Nulo: sem regra.';

-- nulo: a data serve. Senão a sessão mais próxima e a primeira data, a partir da pedida, que respeita todas.
-- Conta o atendimento do pacote não cancelado nem com falta e a baixa de balcão sem agendamento.
CREATE FUNCTION private.brizu_conflito_de_intervalo(
  _client_package_id uuid, _starts_at timestamptz, _ignorar uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  p record;
  v_pedida date;
  v_livre date;
  v_perto date;
  v_dia date;
BEGIN
  -- com o pacote travado: duas marcações de sessões dele se enfileiram
  SELECT sp.intervalo_minimo_dias AS minimo, cp.client_id, cp.shop_id, s.timezone AS fuso
    INTO p
    FROM public.client_packages AS cp
    JOIN public.service_packages AS sp ON sp.id = cp.package_id
    JOIN public.shops AS s ON s.id = cp.shop_id
   WHERE cp.id = _client_package_id
     FOR UPDATE OF cp;
  IF p.minimo IS NULL THEN
    RETURN NULL;
  END IF;
  v_pedida := (_starts_at AT TIME ZONE p.fuso)::date;
  v_livre := v_pedida;

  FOR v_dia IN
    SELECT (a.starts_at AT TIME ZONE p.fuso)::date
      FROM public.appointments AS a
     WHERE a.client_id = p.client_id AND a.shop_id = p.shop_id
       AND a.id IS DISTINCT FROM _ignorar
       AND a.status NOT IN ('canceled', 'no_show')
       AND EXISTS (SELECT 1 FROM public.appointment_status_history AS h
                    WHERE h.appointment_id = a.id AND h.evento = 'pacote'
                      AND h.detalhes ->> 'client_package_id' = _client_package_id::text)
    UNION
    SELECT (b.criada_em AT TIME ZONE p.fuso)::date
      FROM private.sessoes_atendidas_do_pacote AS b
     WHERE b.client_package_id = _client_package_id AND b.pedido_id IS NOT NULL
     ORDER BY 1
  LOOP
    IF abs(v_dia - v_pedida) < p.minimo
       AND (v_perto IS NULL OR abs(v_dia - v_pedida) < abs(v_perto - v_pedida)) THEN
      v_perto := v_dia;
    END IF;
    -- em ordem de data, cada sessão ainda perto empurra a candidata para depois dela
    IF abs(v_dia - v_livre) < p.minimo THEN
      v_livre := v_dia + p.minimo;
    END IF;
  END LOOP;

  IF v_perto IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('sessao', v_perto, 'primeira_data', v_livre);
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_conflito_de_intervalo(uuid, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- o mesmo para um atendimento que já existe: nulo se ele não é de pacote ou se o dia não muda
CREATE FUNCTION private.brizu_intervalo_ao_remarcar(_appointment_id uuid, _starts_at timestamptz)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT private.brizu_conflito_de_intervalo((h.detalhes ->> 'client_package_id')::uuid, _starts_at, _appointment_id)
    FROM public.appointments AS a
    JOIN public.shops AS s ON s.id = a.shop_id
    JOIN public.appointment_status_history AS h ON h.appointment_id = a.id AND h.evento = 'pacote'
   WHERE a.id = _appointment_id
     AND (_starts_at AT TIME ZONE s.timezone)::date <> (a.starts_at AT TIME ZONE s.timezone)::date
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION private.brizu_intervalo_ao_remarcar(uuid, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

-- a equipe marcando com o pacote: o aviso do intervalo, que ela confirma
SELECT pg_temp.trocar('public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean)',
  '_confirmar_expediente boolean DEFAULT false)',
  '_confirmar_expediente boolean DEFAULT false, _confirmar_intervalo boolean DEFAULT false)');
DROP FUNCTION public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean);
SELECT pg_temp.trocar('public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean,boolean)',
  $de$  _duracao integer;
BEGIN$de$,
  $para$  _duracao integer;
  _perto jsonb;
BEGIN$para$);
SELECT pg_temp.trocar('public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean,boolean)',
  '  -- o pacote é DESTE cliente NESTA loja, travado até o fim (duas reservas com o',
  $para$  -- ORDEM DAS TRAVAS: a do profissional antes da linha do pacote, como na remarcação e no mover, que já a seguram
  -- quando conferem o intervalo. Na ordem inversa, marcar e remarcar o mesmo pacote se esperariam em cruz.
  PERFORM private.trava_profissional(_professional_id);

  -- o pacote é DESTE cliente NESTA loja, travado até o fim (duas reservas com o$para$);
SELECT pg_temp.trocar('public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean,boolean)',
  '  -- o atendimento pelo caminho da reserva da equipe (choque, bloqueio, trava do',
  $para$  -- 3702: sessão perto demais de outra do mesmo pacote só grava com a confirmação da equipe
  IF _confirmar_intervalo IS NOT TRUE THEN
    _perto := private.brizu_conflito_de_intervalo(_client_package_id, _starts_at);
    IF _perto IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'INTERVALO_SESSOES') || _perto;
    END IF;
  END IF;

  -- o atendimento pelo caminho da reserva da equipe (choque, bloqueio, trava do$para$);
REVOKE ALL ON FUNCTION public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean,boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean,boolean) TO authenticated;
COMMENT ON FUNCTION public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean,boolean) IS
  'Agendamento rápido usando pacote: cria o atendimento (preço 0, pelo caminho de book_appointment_admin) e consome a sessão do pacote do cliente na MESMA transação; quem: a regra de lock_appointment_actor_scope; pacote do cliente nesta loja, ativo, no prazo, com sessão e que cubra o serviço; fora do expediente só com _confirmar_expediente e conflito com a agenda do Google só com _confirmar_google, e sessão perto demais de outra do pacote só com _confirmar_intervalo (avisos na tela).';

-- a equipe movendo uma sessão do pacote: o mesmo aviso
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz)',
  '_inicio_visto timestamp with time zone DEFAULT NULL::timestamp with time zone)',
  '_inicio_visto timestamp with time zone DEFAULT NULL::timestamp with time zone, _confirmar_intervalo boolean DEFAULT false)');
DROP FUNCTION public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz,boolean)',
  $de$  _leva jsonb := '{}'::jsonb;
BEGIN$de$,
  $para$  _leva jsonb := '{}'::jsonb;
  _perto jsonb;
BEGIN$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz,boolean)',
  $de$    RETURN jsonb_build_object('ok', false, 'code', 'CONFLITO_GOOGLE');
  END IF;$de$,
  $para$    RETURN jsonb_build_object('ok', false, 'code', 'CONFLITO_GOOGLE');
  END IF;
  -- 3702: sessão de pacote perto demais de outra só muda de dia com a confirmação da equipe
  IF _confirmar_intervalo IS NOT TRUE THEN
    _perto := private.brizu_intervalo_ao_remarcar(_appointment_id, _starts_at);
    IF _perto IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'INTERVALO_SESSOES') || _perto;
    END IF;
  END IF;$para$);
REVOKE ALL ON FUNCTION public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz,boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz,boolean) TO authenticated;
COMMENT ON FUNCTION public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz,boolean) IS
  'Mover atendimento (arrastar na Agenda e Trocar profissional): operadores da loja; só em aberto; mesma duração; ao trocar o profissional, o destino precisa atender o serviço (professional_services) e, se o valor ou a duração do cadastro muda, responde VALOR_DIFERENTE até a equipe escolher (_valor manter ou usar, com _visto, o que a tela mostrou); com _profissional_visto e _inicio_visto, recusa com OUTRA_PESSOA_MUDOU quando outra pessoa mudou no meio; choque de horário, reserva de pagamento viva e bloqueio conferidos no banco com a trava do profissional; fora do expediente só com _confirmar_expediente e conflito com a agenda do Google só com _confirmar_google, e sessão de pacote perto demais de outra só com _confirmar_intervalo (avisos na tela); histórico.';

-- "Marcar de novo" devolve o que a equipe já tinha combinado, como já faz com o expediente
SELECT pg_temp.trocar('public.brizu_marcar_de_novo(uuid,uuid)',
  'r.pacote, false, true);',
  'r.pacote, false, true, true);');

-- o cliente (app, Sofia e link passam pelo mesmo miolo)
SELECT pg_temp.trocar('private.brizu_remarcar_nucleo(uuid,timestamptz,uuid,uuid,uuid,text)',
  '  _horas := extract(epoch FROM (_apt.starts_at - now())) / 3600.0;',
  $para$  -- 3702: intervalo entre sessões do pacote
  _motivo := 'intervalo_sessoes:' || (private.brizu_intervalo_ao_remarcar(_appointment_id, _starts_at) ->> 'primeira_data');
  IF _motivo IS NOT NULL THEN
    RETURN QUERY SELECT false, _motivo; RETURN;
  END IF;
  _horas := extract(epoch FROM (_apt.starts_at - now())) / 3600.0;$para$);

-- a remarcação do servidor: a mesma recusa do cliente
SELECT pg_temp.trocar('public.reschedule_appointment_safe(uuid,uuid,timestamptz,timestamptz)',
  $de$  _hold_ate timestamptz;
$de$,
  $para$  _hold_ate timestamptz;
  _motivo text;
$para$);
SELECT pg_temp.trocar('public.reschedule_appointment_safe(uuid,uuid,timestamptz,timestamptz)',
  '  -- agenda do Google do profissional: a Sofia nunca marca por cima (só a',
  $para$  -- 3702: intervalo entre sessões do pacote
  _motivo := 'intervalo_sessoes:' || (private.brizu_intervalo_ao_remarcar(_appointment_id, _starts_at) ->> 'primeira_data');
  IF _motivo IS NOT NULL THEN
    RETURN QUERY SELECT false, _motivo; RETURN;
  END IF;

  -- agenda do Google do profissional: a Sofia nunca marca por cima (só a$para$);

-- a Sofia marcando pelo pacote: a mesma recusa do cliente. As travas seguem a ordem profissional e depois pacote,
-- porque o atendimento é criado antes
SELECT pg_temp.trocar('public.sofia_reservar_por_mensagem(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,text,boolean)',
  '    SELECT c.ok, c.sessions_left, c.error INTO _consumo',
  $para$    -- 3702: intervalo entre sessões. A exceção desfaz o atendimento criado acima e o marcador da mensagem
    DECLARE
      _livre text := private.brizu_conflito_de_intervalo(_pacote, _starts_at) ->> 'primeira_data';
    BEGIN
      IF _livre IS NOT NULL THEN
        RAISE EXCEPTION 'intervalo_sessoes:%', _livre USING ERRCODE = 'P0001';
      END IF;
    END;
    SELECT c.ok, c.sessions_left, c.error INTO _consumo$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
