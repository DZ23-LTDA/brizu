-- Desfaz 20261124003702: sai a regra do intervalo entre sessões. O número configurado em cada pacote é apagado.
BEGIN;
SET LOCAL lock_timeout = '5s';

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

SELECT pg_temp.trocar('public.sofia_reservar_por_mensagem(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,text,boolean)',
  $de$    -- 3702: intervalo entre sessões. A exceção desfaz o atendimento criado acima e o marcador da mensagem
    DECLARE
      _livre text := private.brizu_conflito_de_intervalo(_pacote, _starts_at) ->> 'primeira_data';
    BEGIN
      IF _livre IS NOT NULL THEN
        RAISE EXCEPTION 'intervalo_sessoes:%', _livre USING ERRCODE = 'P0001';
      END IF;
    END;
    SELECT c.ok, c.sessions_left, c.error INTO _consumo$de$,
  '    SELECT c.ok, c.sessions_left, c.error INTO _consumo');

SELECT pg_temp.trocar('public.reschedule_appointment_safe(uuid,uuid,timestamptz,timestamptz)',
  $de$  -- 3702: intervalo entre sessões do pacote
  _motivo := 'intervalo_sessoes:' || (private.brizu_intervalo_ao_remarcar(_appointment_id, _starts_at) ->> 'primeira_data');
  IF _motivo IS NOT NULL THEN
    RETURN QUERY SELECT false, _motivo; RETURN;
  END IF;

  -- agenda do Google do profissional: a Sofia nunca marca por cima (só a$de$,
  '  -- agenda do Google do profissional: a Sofia nunca marca por cima (só a');
SELECT pg_temp.trocar('public.reschedule_appointment_safe(uuid,uuid,timestamptz,timestamptz)',
  $de$  _hold_ate timestamptz;
  _motivo text;
$de$,
  $para$  _hold_ate timestamptz;
$para$);

SELECT pg_temp.trocar('private.brizu_remarcar_nucleo(uuid,timestamptz,uuid,uuid,uuid,text)',
  $de$  -- 3702: intervalo entre sessões do pacote
  _motivo := 'intervalo_sessoes:' || (private.brizu_intervalo_ao_remarcar(_appointment_id, _starts_at) ->> 'primeira_data');
  IF _motivo IS NOT NULL THEN
    RETURN QUERY SELECT false, _motivo; RETURN;
  END IF;
  _horas := extract(epoch FROM (_apt.starts_at - now())) / 3600.0;$de$,
  '  _horas := extract(epoch FROM (_apt.starts_at - now())) / 3600.0;');

SELECT pg_temp.trocar('public.brizu_marcar_de_novo(uuid,uuid)',
  'r.pacote, false, true, true);',
  'r.pacote, false, true);');

SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz,boolean)',
  '_inicio_visto timestamp with time zone DEFAULT NULL::timestamp with time zone, _confirmar_intervalo boolean DEFAULT false)',
  '_inicio_visto timestamp with time zone DEFAULT NULL::timestamp with time zone)');
DROP FUNCTION public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz,boolean);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz)',
  $de$    RETURN jsonb_build_object('ok', false, 'code', 'CONFLITO_GOOGLE');
  END IF;
  -- 3702: sessão de pacote perto demais de outra só muda de dia com a confirmação da equipe
  IF _confirmar_intervalo IS NOT TRUE THEN
    _perto := private.brizu_intervalo_ao_remarcar(_appointment_id, _starts_at);
    IF _perto IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'INTERVALO_SESSOES') || _perto;
    END IF;
  END IF;$de$,
  $para$    RETURN jsonb_build_object('ok', false, 'code', 'CONFLITO_GOOGLE');
  END IF;$para$);
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz)',
  $de$  _leva jsonb := '{}'::jsonb;
  _perto jsonb;
BEGIN$de$,
  $para$  _leva jsonb := '{}'::jsonb;
BEGIN$para$);
REVOKE ALL ON FUNCTION public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz) TO authenticated;
COMMENT ON FUNCTION public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz) IS
  'Mover atendimento (arrastar na Agenda e Trocar profissional): operadores da loja; só em aberto; mesma duração; ao trocar o profissional, o destino precisa atender o serviço (professional_services) e, se o valor ou a duração do cadastro muda, responde VALOR_DIFERENTE até a equipe escolher (_valor manter ou usar, com _visto, o que a tela mostrou); com _profissional_visto e _inicio_visto, recusa com OUTRA_PESSOA_MUDOU quando outra pessoa mudou no meio; choque de horário, reserva de pagamento viva e bloqueio conferidos no banco com a trava do profissional; fora do expediente só com _confirmar_expediente e conflito com a agenda do Google só com _confirmar_google (avisos na tela); histórico.';

SELECT pg_temp.trocar('public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean,boolean)',
  '_confirmar_expediente boolean DEFAULT false, _confirmar_intervalo boolean DEFAULT false)',
  '_confirmar_expediente boolean DEFAULT false)');
DROP FUNCTION public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean,boolean);
SELECT pg_temp.trocar('public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean)',
  $de$  -- ORDEM DAS TRAVAS: a do profissional antes da linha do pacote, como na remarcação e no mover, que já a seguram
  -- quando conferem o intervalo. Na ordem inversa, marcar e remarcar o mesmo pacote se esperariam em cruz.
  PERFORM private.trava_profissional(_professional_id);

  -- o pacote é DESTE cliente NESTA loja, travado até o fim (duas reservas com o$de$,
  '  -- o pacote é DESTE cliente NESTA loja, travado até o fim (duas reservas com o');
SELECT pg_temp.trocar('public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean)',
  $de$  -- 3702: sessão perto demais de outra do mesmo pacote só grava com a confirmação da equipe
  IF _confirmar_intervalo IS NOT TRUE THEN
    _perto := private.brizu_conflito_de_intervalo(_client_package_id, _starts_at);
    IF _perto IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'INTERVALO_SESSOES') || _perto;
    END IF;
  END IF;

  -- o atendimento pelo caminho da reserva da equipe (choque, bloqueio, trava do$de$,
  '  -- o atendimento pelo caminho da reserva da equipe (choque, bloqueio, trava do');
SELECT pg_temp.trocar('public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean)',
  $de$  _duracao integer;
  _perto jsonb;
BEGIN$de$,
  $para$  _duracao integer;
BEGIN$para$);
REVOKE ALL ON FUNCTION public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean) TO authenticated;
COMMENT ON FUNCTION public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean) IS
  'Agendamento rápido usando pacote: cria o atendimento (preço 0, pelo caminho de book_appointment_admin) e consome a sessão do pacote do cliente na MESMA transação; quem: a regra de lock_appointment_actor_scope; pacote do cliente nesta loja, ativo, no prazo, com sessão e que cubra o serviço; fora do expediente só com _confirmar_expediente e conflito com a agenda do Google só com _confirmar_google (avisos na tela).';

DROP FUNCTION private.brizu_intervalo_ao_remarcar(uuid, timestamptz);
DROP FUNCTION private.brizu_conflito_de_intervalo(uuid, timestamptz, uuid);
ALTER TABLE public.service_packages DROP COLUMN intervalo_minimo_dias;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
