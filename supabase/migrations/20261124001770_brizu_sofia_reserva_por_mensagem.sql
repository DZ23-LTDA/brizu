-- =============================================================================
-- Sofia: uma mensagem do cliente não vira reserva duas vezes.
--
-- A Sofia local (src/lib/sofia-barber.server.ts) é disparada pela fila
-- sofia_dispatch_outbox, que entrega "pelo menos uma vez": se o despacho cai
-- DEPOIS de a ferramenta create_appointment reservar e ANTES de o item ser
-- concluído, o item volta, o modelo roda de novo sobre a MESMA mensagem e
-- reservava de novo (book_appointment_admin/any_professional não têm chave de
-- idempotência). Com a reserva viva, o retry recebia slot_taken e respondia
-- errado; se o cliente tinha cancelado nesse meio-tempo, a reserva era
-- RECRIADA (e o pacote consumido de novo).
--
-- Agora a reserva da Sofia passa por sofia_reservar_por_mensagem, numa
-- transação só e sob trava da mensagem, com um marcador durável por pedido:
--   - o marcador guarda o CONTEÚDO do pedido (serviço, horário, profissional),
--     um ordinal (1, 2… na ordem de criação, para uma mensagem com dois pedidos,
--     ex.: "eu e meu filho", mesmo idênticos) e a EXECUÇÃO da Sofia que o criou;
--   - pedido igual a um marcador de execução ANTERIOR: devolve a reserva já
--     feita e o status dela, SEM reservar (mesmo cancelada ou apagada) —
--     cada marcador serve uma vez por execução (execucao_ultima);
--   - a mensagem já tem marcador de execução anterior e o pedido não bate com
--     nenhum: NÃO reserva ('pedido_diferente') — a Sofia confirma o que já foi
--     feito e pergunta antes de criar outro;
--   - sem marcador anterior: reserva (book_appointment_admin com profissional,
--     book_appointment_any_professional_admin sem), DEBITA o pacote do cliente
--     que cobre o serviço (consume_package_session; preço zerado) e grava o
--     marcador com o resultado do pacote — tudo na MESMA transação. No
--     reprocessamento, o pacote não é debitado de novo: o resultado volta do
--     marcador.
-- Casar pelo conteúdo, e não pela ordem das chamadas nem pelo nome do cliente:
-- no retry o modelo pode chamar as ferramentas em outra ordem e escrever o
-- nome de outro jeito; serviço e horário são o que identifica o pedido.
--
-- Dentro da MESMA execução, o modelo pode repetir a ferramenta (laço do
-- agente). Um pedido igual a outro JÁ atendido nesta execução é repetição e
-- devolve a reserva feita — a não ser que traga outra pessoa (_pessoa, ex.:
-- "eu e meu filho": o 2º pedido vem com o nome do filho). O retry casa também
-- pela pessoa: a reserva de uma nunca é devolvida ao pedido de outra. E nenhuma mensagem
-- passa de 4 reservas (limite de segurança: acima disso, 'pedido_diferente').
-- Modo só consulta (_so_consultar): a ferramenta da Sofia, ao ver o horário
-- ocupado, pergunta se é pela reserva desta mensagem (retry) antes de dizer
-- "indisponível" — sem marcador, 'sem_marcador' e nada é reservado.
-- A execução é uma por TENTATIVA de provedor (o fallback para outro modelo
-- enxerga as reservas da tentativa anterior como já processadas).
--
-- O marcador não tem FK para appointments: a reserva pode ser apagada, e o
-- marcador continua impedindo que a mesma mensagem a recrie.
-- Permissões: tabela só pela função; função só para service_role.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.sofia_reserva_da_mensagem (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL REFERENCES public.whatsapp_messages(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  ordinal integer NOT NULL CHECK (ordinal >= 1),
  service_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  professional_id uuid,
  -- outra pessoa no mesmo pedido da mesma mensagem ("eu e meu filho"); NULL = o próprio cliente
  pessoa text CHECK (pessoa IS NULL OR length(pessoa) BETWEEN 1 AND 120),
  appointment_id uuid NOT NULL,
  execucao_criacao uuid NOT NULL,
  execucao_ultima uuid NOT NULL,
  -- resultado do pacote na reserva (debitado na mesma transação)
  pacote_consumido boolean NOT NULL DEFAULT false,
  sessoes_restantes integer,
  pacote_erro text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sofia_reserva_da_mensagem_ordinal_uniq UNIQUE (message_id, ordinal)
);

COMMENT ON TABLE public.sofia_reserva_da_mensagem IS
  'Marcador durável: pedido de reserva já atendido pela Sofia para uma mensagem de entrada (impede recriar a reserva no reprocessamento da fila). Só via sofia_reservar_por_mensagem.';

ALTER TABLE public.sofia_reserva_da_mensagem ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sofia_reserva_da_mensagem FROM PUBLIC, anon, authenticated;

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
  'Reserva da Sofia com marcador por mensagem (reprocessamento da fila não recria a reserva). Só service_role.';

REVOKE ALL ON FUNCTION public.sofia_reservar_por_mensagem(uuid, uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sofia_reservar_por_mensagem(uuid, uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, text, boolean)
  TO service_role;
