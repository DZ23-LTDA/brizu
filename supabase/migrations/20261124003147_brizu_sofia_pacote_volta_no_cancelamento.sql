-- A reserva da Sofia com pacote passa a ligar o atendimento ao pacote, e o
-- cancelamento devolve a sessão.
--
-- Defeito: sofia_reservar_por_mensagem (20261124001770) escolhia o pacote, chamava
-- consume_package_session e zerava o preço, mas não gravava o evento 'pacote' em
-- appointment_status_history. O gatilho de devolução
-- (brizu_devolve_sessao_de_pacote_ao_cancelar, 20261124001940) acha o pacote só por
-- esse evento: sem ele, o cancelamento não devolvia a sessão e a cliente perdia uma
-- sessão paga (pacote de 4, a Sofia reserva: 1 de 4; cancela: continua 1 de 4).
--
-- 1) A função é recriada igual à da 1770, com uma mudança: depois do débito, grava
--    o evento 'pacote' com o client_package_id (a mesma ligação que
--    brizu_agendar_com_pacote grava), origem 'sofia', quem fez NULL (o servidor).
--    brizu_agendar_com_pacote e consume_package_session não mudam aqui.
-- 2) REPARO das reservas antigas da Sofia: marcador com pacote_consumido e sem o
--    evento. O marcador não guardou QUAL pacote, e "só há um pacote possível" não é
--    prova (o debitado pode ter sumido, e a devolução iria para outro). A prova é a
--    transação: o débito e o marcador foram gravados juntos, então o updated_at do
--    pacote (gatilho trg_client_packages_uat, now()) é IGUAL ao created_at do
--    marcador (now()), e o saldo do pacote é o sessoes_restantes que o marcador
--    guardou. Só com as duas coisas, num pacote do mesmo cliente e loja, o reparo
--    liga. Pacote mexido depois da reserva perde a prova: fica de fora, contado, para
--    conferência da dona. As canceladas NÃO são reparadas: a sessão delas não voltou
--    e devolver agora é mexer em saldo, decisão da dona (relatório no roteiro).
--    Idempotente: NOT EXISTS + o índice único de um 'pacote' por atendimento.
-- Concorrência: uma reserva que começou pela função antiga grava o marcador sem o
-- evento. O reparo trava a tabela dos marcadores (ACCESS EXCLUSIVE) antes de ler: a
-- função lê essa tabela logo no começo e segura a trava de leitura até o fim, então o
-- reparo espera toda chamada em curso terminar e a enxerga. Sobra a chamada antiga que
-- ficou esperando a trava: a migração roda com o app parado (roteiro, Etapa 2) e o
-- roteiro manda rodar o reparo de novo antes de religar, como conferência.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.sofia_reservar_por_mensagem(
  _message_id uuid,
  _execucao uuid,
  _shop_id uuid,
  _professional_id uuid,
  _service_id uuid,
  _client_id uuid,
  _starts_at timestamp with time zone,
  _ends_at timestamp with time zone,
  _price numeric,
  _notes text DEFAULT NULL::text,
  _pessoa text DEFAULT NULL::text,
  _so_consultar boolean DEFAULT false
)
RETURNS TABLE(
  ok boolean,
  reserva_id uuid,
  profissional_id uuid,
  erro text,
  situacao text,
  status_reserva text,
  pacote_consumido boolean,
  sessoes_restantes integer,
  pacote_erro text,
  atendidos jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  _m record;
  _b record;
  _ord integer;
  _status text;
  _pacote uuid;
  _consumo record;
  _pacote_ok boolean := false;
  _restantes integer;
  _pacote_erro text;
  -- nome normalizado (caixa e espaços): "Filho", " filho" e "FILHO" são a mesma pessoa
  _pessoa_n text := nullif(left(lower(btrim(regexp_replace(coalesce(_pessoa, ''), '\s+', ' ', 'g'))), 120), '');
  _erro_pd text;
BEGIN
  IF _message_id IS NULL OR _execucao IS NULL OR _shop_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'mensagem_obrigatoria'::text,
      'invalida'::text, NULL::text, false, NULL::integer, NULL::text, NULL::jsonb;
    RETURN;
  END IF;

  -- uma decisão por vez para a mesma mensagem
  PERFORM pg_advisory_xact_lock(hashtextextended('sofia_mensagem:' || _message_id::text, 0));

  -- só mensagem DE ENTRADA desta loja
  IF NOT EXISTS (
    SELECT 1 FROM public.whatsapp_messages w
     WHERE w.id = _message_id AND w.shop_id = _shop_id AND w.direction = 'inbound'
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'mensagem_invalida'::text,
      'invalida'::text, NULL::text, false, NULL::integer, NULL::text, NULL::jsonb;
    RETURN;
  END IF;

  -- REPETIÇÃO na mesma execução (laço do agente): o mesmo pedido, para a mesma
  -- pessoa, já atendido nesta execução devolve a reserva feita, sem reservar
  SELECT s.id, s.appointment_id, s.professional_id, s.pacote_consumido, s.sessoes_restantes,
         s.pacote_erro
    INTO _m
    FROM public.sofia_reserva_da_mensagem s
   WHERE s.message_id = _message_id
     AND s.execucao_ultima = _execucao
     AND s.service_id = _service_id
     AND s.starts_at = _starts_at
     AND (_professional_id IS NULL OR s.professional_id = _professional_id)
     AND s.pessoa IS NOT DISTINCT FROM _pessoa_n
   ORDER BY s.ordinal
   LIMIT 1;
  IF FOUND THEN
    SELECT a.status::text INTO _status
      FROM public.appointments a
     WHERE a.id = _m.appointment_id AND a.shop_id = _shop_id
       FOR SHARE;
    -- erro 'repeticao' (ok continua true): avisa a Sofia de que NÃO houve
    -- reserva nova — se era para outra pessoa, ela precisa dizer quem
    RETURN QUERY SELECT true, _m.appointment_id, _m.professional_id, 'repeticao'::text,
      'ja_processada'::text, coalesce(_status, 'apagada'), _m.pacote_consumido,
      _m.sessoes_restantes, _m.pacote_erro, NULL::jsonb;
    RETURN;
  END IF;

  -- o mesmo pedido de uma execução ANTERIOR: a reserva já feita, sem reservar
  SELECT s.id, s.appointment_id, s.professional_id, s.pacote_consumido, s.sessoes_restantes,
         s.pacote_erro
    INTO _m
    FROM public.sofia_reserva_da_mensagem s
   WHERE s.message_id = _message_id
     AND s.service_id = _service_id
     AND s.starts_at = _starts_at
     AND s.execucao_ultima IS DISTINCT FROM _execucao
     AND (_professional_id IS NULL OR s.professional_id = _professional_id)
     -- a MESMA pessoa: o pedido de quem não foi atendido nunca devolve a
     -- reserva de outra (se o nome mudou no retry, cai em 'pedido_diferente'
     -- e a Sofia pergunta — nunca confirma a reserva errada)
     AND s.pessoa IS NOT DISTINCT FROM _pessoa_n
   ORDER BY s.ordinal
   LIMIT 1
   FOR UPDATE;
  IF FOUND THEN
    UPDATE public.sofia_reserva_da_mensagem SET execucao_ultima = _execucao WHERE id = _m.id;
    SELECT a.status::text INTO _status
      FROM public.appointments a
     WHERE a.id = _m.appointment_id AND a.shop_id = _shop_id
       FOR SHARE;
    RETURN QUERY SELECT true, _m.appointment_id, _m.professional_id, NULL::text,
      'ja_processada'::text, coalesce(_status, 'apagada'), _m.pacote_consumido,
      _m.sessoes_restantes, _m.pacote_erro, NULL::jsonb;
    RETURN;
  END IF;

  -- a mensagem já foi atendida numa execução anterior e este pedido é outro,
  -- ou a mensagem já chegou ao limite de reservas: não reserva sem o cliente
  -- confirmar
  IF EXISTS (
    SELECT 1 FROM public.sofia_reserva_da_mensagem s
     WHERE s.message_id = _message_id AND s.execucao_criacao <> _execucao
  ) THEN
    _erro_pd := 'mensagem_ja_atendida';
  ELSIF (SELECT count(*) FROM public.sofia_reserva_da_mensagem s
          WHERE s.message_id = _message_id) >= 4 THEN
    _erro_pd := 'limite_da_mensagem';
  END IF;
  IF _erro_pd IS NOT NULL THEN
    -- o que já foi atendido nesta mensagem, para a Sofia confirmar sem inventar
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, _erro_pd,
      'pedido_diferente'::text, NULL::text, false, NULL::integer, NULL::text,
      (SELECT jsonb_agg(jsonb_build_object(
                'service_id', s.service_id,
                'starts_at', s.starts_at,
                'professional_id', s.professional_id,
                'appointment_id', s.appointment_id,
                'status', coalesce(a.status::text, 'apagada'))
              ORDER BY s.ordinal)
         FROM public.sofia_reserva_da_mensagem s
         LEFT JOIN public.appointments a ON a.id = s.appointment_id AND a.shop_id = _shop_id
        WHERE s.message_id = _message_id);
    RETURN;
  END IF;

  -- SÓ CONSULTA: quem chama viu o horário ocupado e quer saber se é pela
  -- reserva já feita desta mensagem (respondida acima); sem marcador, não
  -- reserva nada
  IF coalesce(_so_consultar, false) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, NULL::text,
      'sem_marcador'::text, NULL::text, false, NULL::integer, NULL::text, NULL::jsonb;
    RETURN;
  END IF;

  -- reserva NOVA só para a mensagem de entrada mais recente da conversa: se o
  -- cliente mandou outra depois (enquanto o modelo pensava), o item dela
  -- responde a conversa inteira — esta não reserva uma intenção já superada.
  -- (O retry de reserva já feita, acima, continua devolvendo a reserva.)
  -- Serializado com a chegada de mensagens: trava a linha da conversa (FOR
  -- SHARE) antes de conferir. Toda mensagem gravada faz UPDATE dessa linha na
  -- mesma transação (gatilho trg_wa_msg_bump / bump_wa_conversation): se uma
  -- mensagem nova está sendo gravada, esta espera o commit dela e a enxerga
  -- (recusa); se esta trava primeiro, a mensagem nova só entra depois da
  -- reserva (a ordem real dos fatos).
  PERFORM 1
    FROM public.whatsapp_conversations c
    JOIN public.whatsapp_messages w ON w.conversation_id = c.id
   WHERE w.id = _message_id
     FOR SHARE OF c;
  IF EXISTS (
    SELECT 1
      FROM public.whatsapp_messages w
      JOIN public.whatsapp_messages n
        ON n.conversation_id = w.conversation_id
       AND n.direction = 'inbound'
       AND n.id <> w.id
       AND (n.created_at, n.id) > (w.created_at, w.id)
     WHERE w.id = _message_id
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'mensagem_superada'::text,
      'nova'::text, NULL::text, false, NULL::integer, NULL::text, NULL::jsonb;
    RETURN;
  END IF;

  -- reserva nova (as funções de reserva conferem loja, cliente, profissional,
  -- serviço, horário e conflito, sob a trava do profissional)
  IF _professional_id IS NOT NULL THEN
    SELECT b.ok, b.appointment_id, _professional_id AS professional_id, b.error
      INTO _b
      FROM public.book_appointment_admin(
        _shop_id, _professional_id, _service_id, _client_id, _starts_at, _ends_at, _price, _notes
      ) AS b;
  ELSE
    SELECT b.ok, b.appointment_id, b.professional_id, b.error
      INTO _b
      FROM public.book_appointment_any_professional_admin(
        _shop_id, _service_id, _client_id, _starts_at, _ends_at, _price, _notes
      ) AS b;
  END IF;

  IF NOT coalesce(_b.ok, false) OR _b.appointment_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, coalesce(_b.error, 'book_failed'),
      'nova'::text, NULL::text, false, NULL::integer, NULL::text, NULL::jsonb;
    RETURN;
  END IF;

  -- pacote ativo, válido e com saldo do cliente, DESTA loja, que cobre o
  -- serviço (lista vazia = cobre todos): debitado AQUI, na transação da
  -- reserva — o retry não debita de novo
  SELECT cp.id INTO _pacote
    FROM public.client_packages cp
    JOIN public.service_packages sp ON sp.id = cp.package_id
   WHERE cp.shop_id = _shop_id
     AND sp.shop_id = _shop_id
     AND cp.client_id = _client_id
     AND cp.status = 'active'
     AND (cp.expires_at IS NULL OR cp.expires_at >= now())
     AND cp.sessions_used < cp.total_sessions
     AND (coalesce(cardinality(sp.service_ids), 0) = 0 OR _service_id = ANY (sp.service_ids))
   ORDER BY cp.expires_at NULLS LAST, cp.created_at, cp.id
   LIMIT 1
   -- trava o pacote escolhido: uma reserva concorrente do mesmo cliente espera,
   -- e o filtro de saldo é reavaliado (pacote esgotado por ela é pulado e o
   -- próximo válido é escolhido)
   FOR UPDATE OF cp;
  IF _pacote IS NOT NULL THEN
    SELECT c.ok, c.sessions_left, c.error INTO _consumo
      FROM public.consume_package_session(_pacote) AS c;
    IF coalesce(_consumo.ok, false) THEN
      _pacote_ok := true;
      _restantes := _consumo.sessions_left;
      UPDATE public.appointments
         SET price = 0,
             notes = concat_ws(' · ', nullif(notes, ''), 'Pago via pacote (sessão consumida pela Sofia)')
       WHERE id = _b.appointment_id;
      -- a ligação atendimento -> pacote, a mesma de brizu_agendar_com_pacote: é por
      -- ela que o gatilho brizu_devolve_sessao_de_pacote_ao_cancelar devolve a
      -- sessão no cancelamento (sem ela, a sessão paga se perdia)
      INSERT INTO public.appointment_status_history
        (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
      SELECT a.id, _shop_id, 'pacote', a.status, a.status, NULL, 'sofia', NULL,
             jsonb_build_object('client_package_id', cp.id,
                                'sessions_used', cp.sessions_used,
                                'total_sessions', cp.total_sessions)
        FROM public.appointments a
        JOIN public.client_packages cp ON cp.id = _pacote AND cp.shop_id = _shop_id
       WHERE a.id = _b.appointment_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'sofia: o pacote % não ficou ligado ao atendimento %', _pacote, _b.appointment_id
          USING ERRCODE = 'P0001';
      END IF;
    ELSE
      _pacote_erro := coalesce(_consumo.error, 'unknown');
    END IF;
  END IF;

  SELECT coalesce(max(s.ordinal), 0) + 1 INTO _ord
    FROM public.sofia_reserva_da_mensagem s
   WHERE s.message_id = _message_id;

  INSERT INTO public.sofia_reserva_da_mensagem (
    message_id, shop_id, ordinal, service_id, starts_at, professional_id,
    pessoa, appointment_id, execucao_criacao, execucao_ultima,
    pacote_consumido, sessoes_restantes, pacote_erro
  ) VALUES (
    _message_id, _shop_id, _ord, _service_id, _starts_at, _b.professional_id,
    _pessoa_n, _b.appointment_id, _execucao, _execucao,
    _pacote_ok, _restantes, _pacote_erro
  );

  SELECT a.status::text INTO _status FROM public.appointments a WHERE a.id = _b.appointment_id;
  RETURN QUERY SELECT true, _b.appointment_id, _b.professional_id, NULL::text,
    'nova'::text, _status, _pacote_ok, _restantes, _pacote_erro, NULL::jsonb;
END;
$$;

COMMENT ON FUNCTION public.sofia_reservar_por_mensagem(uuid, uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, text, boolean) IS
  'Reserva da Sofia com marcador por mensagem (reprocessamento da fila não recria a reserva). Com pacote: debita a sessão e grava o evento ''pacote'' (a devolução no cancelamento depende dele). Só service_role.';

REVOKE ALL ON FUNCTION public.sofia_reservar_por_mensagem(uuid, uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sofia_reservar_por_mensagem(uuid, uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, text, boolean)
  TO service_role;

-- 2) REPARO (só o que tem a prova do pacote debitado e não foi cancelado). Função privada
-- para o teste e para rodar de novo, se preciso: idempotente.
CREATE OR REPLACE FUNCTION private.brizu_reparo_pacote_da_sofia()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $$
DECLARE
  _sem_evento integer;
  _ligadas integer;
  _canceladas integer;
  _sem_prova integer;
BEGIN
  -- espera as reservas em curso (elas leem esta tabela no começo) e segura as novas
  LOCK TABLE public.sofia_reserva_da_mensagem IN ACCESS EXCLUSIVE MODE;
  CREATE TEMP TABLE IF NOT EXISTS brizu_3147_candidatas (
    appointment_id uuid, reservada_em timestamptz, shop_id uuid, status text, pacotes uuid[]
  ) ON COMMIT DROP;
  TRUNCATE brizu_3147_candidatas;
  INSERT INTO brizu_3147_candidatas
  SELECT s.appointment_id, s.created_at, a.shop_id, a.status::text,
         (SELECT array_agg(cp.id ORDER BY cp.id)
            FROM public.client_packages cp
           WHERE cp.shop_id = a.shop_id
             AND cp.client_id = a.client_id
             -- a prova: gravado na mesma transação do marcador, com o saldo que ele guardou
             AND cp.updated_at = s.created_at
             AND cp.total_sessions - cp.sessions_used = s.sessoes_restantes)
    FROM public.sofia_reserva_da_mensagem s
    JOIN public.appointments a ON a.id = s.appointment_id AND a.shop_id = s.shop_id
   WHERE s.pacote_consumido
     AND NOT EXISTS (SELECT 1 FROM public.appointment_status_history h
                      WHERE h.appointment_id = s.appointment_id AND h.evento = 'pacote');

  SELECT count(*) INTO _sem_evento FROM brizu_3147_candidatas;
  SELECT count(*) INTO _canceladas FROM brizu_3147_candidatas WHERE status = 'canceled';
  SELECT count(*) INTO _sem_prova FROM brizu_3147_candidatas
   WHERE status <> 'canceled' AND coalesce(cardinality(pacotes), 0) <> 1;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes, criado_em)
  SELECT c.appointment_id, c.shop_id, 'pacote', c.status::public.appointment_status,
         c.status::public.appointment_status, NULL, 'sofia', 'reparo da 003147',
         jsonb_build_object('client_package_id', c.pacotes[1], 'reparo', '20261124003147'),
         c.reservada_em
    FROM brizu_3147_candidatas c
   WHERE c.status <> 'canceled' AND cardinality(c.pacotes) = 1
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS _ligadas = ROW_COUNT;

  RETURN jsonb_build_object('sem_evento', _sem_evento, 'ligadas', _ligadas,
                            'canceladas_sem_devolucao', _canceladas, 'sem_prova_do_pacote', _sem_prova);
END;
$$;

COMMENT ON FUNCTION private.brizu_reparo_pacote_da_sofia() IS
  'Reparo da 003147: liga ao pacote as reservas da Sofia que debitaram a sessão sem gravar o evento ''pacote'' (só com a prova do pacote debitado, a mesma transação e o mesmo saldo, e não canceladas). Idempotente. As outras ficam para a dona.';
REVOKE ALL ON FUNCTION private.brizu_reparo_pacote_da_sofia() FROM PUBLIC, anon, authenticated, service_role;

DO $reparo$
DECLARE
  _r jsonb := private.brizu_reparo_pacote_da_sofia();
BEGIN
  RAISE NOTICE '003147: % reserva(s) da Sofia com pacote sem o evento; % ligada(s); % cancelada(s) sem devolução (decisão da dona); % sem a prova do pacote debitado (fora do reparo, conferir à mão)',
    _r ->> 'sem_evento', _r ->> 'ligadas', _r ->> 'canceladas_sem_devolucao', _r ->> 'sem_prova_do_pacote';
END
$reparo$;

COMMIT;
