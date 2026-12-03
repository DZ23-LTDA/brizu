-- Envio único do WhatsApp pela chave do chamador (externalId), com trava durável.
--
-- O hub (src/lib/whatsapp-hub.server.ts) recebia `externalId` (ex.:
-- review-reply:<id>, o event_id do outbox, campaign-recipient:<id>) mas não o
-- usava como trava: um retry ou um duplo clique reenviava o texto, e o registro
-- só era gravado depois do POST. Agora o hub RESERVA a chave antes de chamar o
-- provedor:
--   * reserva nova (ou uma que falhou de vez) -> 'reservado': pode enviar;
--   * já enviada -> 'enviado' com o id do provedor: o hub devolve esse resultado
--     (replay), sem novo POST;
--   * reservada por outra chamada há menos de 10 minutos (envio em andamento)
--     ou com desfecho INCERTO (pode ter saído) -> 'em_andamento': o hub NÃO
--     envia de novo;
--   * reservada há 10 minutos ou mais SEM desfecho (o processo caiu antes de
--     registrar qualquer resultado) -> a reserva vence e esta chamada a retoma
--     ('reservado'), para a chave não ficar travada para sempre.
-- Duas fases, para nunca reenviar algo que pode ter saído: 'reservado' (antes do
-- POST; pode vencer) e 'enviando' (gravado por brizu_whatsapp_iniciar_envio
-- LOGO ANTES do POST, com a tentativa como cerca; NUNCA vence). Uma chamada
-- atrasada cuja reserva venceu e foi retomada não passa da cerca e não envia.
-- Depois do POST: enviado -> brizu_whatsapp_concluir_envio (grava o id);
-- falha definitiva (o provedor recusou, nada saiu) -> brizu_whatsapp_liberar_envio
-- (a chave pode ser tentada de novo); desfecho incerto ->
-- brizu_whatsapp_marcar_incerto: 'incerto' nunca vence nem reenvia sozinho (só
-- a reconciliação, com o recibo, o conclui).
--
-- A tabela é privada; só o service_role chama as funções (o hub roda no
-- servidor com service role). A chave é única por loja.
--
-- Reconciliação das campanhas (brizu_reconciliar_campanhas_whatsapp): a
-- entrega de campanha que começou (delivery_started_at) e foi largada pelo
-- worker (reserva do outbox vencida) não volta sozinha ao claim do outbox. A
-- cada lote, o consumidor chama esta função, que olha a trava do hub da chave
-- campaign-recipient:<id>:
--   'enviado' -> ack com o recibo; o evento fecha;
--   SEM linha na trava (o worker caiu antes de reservar: nenhum POST houve),
--   'falhou' (nada saiu; pode ser de uma tentativa ANTERIOR) ou 'reservado'
--   vencido (10 min, a mesma regra da trava) -> devolve à fila (limpa o
--   início; nova tentativa); no teto de 5 tentativas, fail;
--   'reservado' recente -> não mexe;
--   'incerto' ou 'enviando' (o POST pode ter saído) há mais de 24 h -> o
--   destinatário FALHA com 'sem_confirmacao_do_provedor' (nunca reenvia), para
--   uma entrega sem confirmação não prender a campanha para sempre;
--   destinatário já resolvido (sent/failed/skipped) com o evento preso -> fecha.
--
-- Devolver à fila (brizu_campanha_devolver_a_fila): para o consumidor, quando
-- o envio NÃO saiu por motivo passageiro (trava indisponível, limite da Meta,
-- número desconectado): limpa o início da entrega para o outbox tentar de novo
-- (o consumidor adia e conta a tentativa); no teto, o destinatário falha.
--
-- Liberação manual (brizu_whatsapp_liberar_incerto): 'incerto' e 'enviando'
-- nunca vencem sozinhos; quem confere no WhatsApp que a mensagem NÃO saiu libera
-- a chave pelo servidor (service_role), registrando o motivo.

-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;

CREATE TABLE IF NOT EXISTS private.whatsapp_envios (
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  external_id text NOT NULL CHECK (length(btrim(external_id)) BETWEEN 1 AND 300),
  situacao text NOT NULL CHECK (situacao IN ('reservado', 'enviando', 'enviado', 'falhou', 'incerto')),
  provider_message_id text,
  motivo text,
  tentativas integer NOT NULL DEFAULT 1 CHECK (tentativas >= 1),
  reservado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, external_id),
  CHECK (situacao <> 'enviado' OR NULLIF(btrim(provider_message_id), '') IS NOT NULL)
);
REVOKE ALL ON TABLE private.whatsapp_envios FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE private.whatsapp_envios IS
  'Trava durável do envio do WhatsApp por (loja, externalId): reservado (antes do POST; vence em 10 min), enviando (POST iniciado; nunca vence), enviado com o id do provedor, falhou (nada saiu; liberado), incerto (pode ter saído; nunca vence). Só pelas funções brizu_whatsapp_* (service_role).';

-- Reserva a chave. Devolve a situação para quem chamou:
--   'reservado'   = esta chamada tem a reserva e pode enviar;
--   'enviado'     = já foi enviada (replay; provider_message_id preenchido);
--   'em_andamento'= reservada por outra chamada (há menos de 10 min) ou com
--                   desfecho incerto.
CREATE OR REPLACE FUNCTION public.brizu_whatsapp_reservar_envio(_shop_id uuid, _external_id text)
RETURNS TABLE(situacao text, provider_message_id text, tentativa integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_chave text := btrim(coalesce(_external_id, ''));
  v private.whatsapp_envios%ROWTYPE;
BEGIN
  IF _shop_id IS NULL OR v_chave = '' THEN
    RAISE EXCEPTION 'whatsapp_envio_chave_invalida' USING ERRCODE = '22023';
  END IF;

  -- a 2ª chamada simultânea espera a 1ª confirmar (índice único) e não insere
  INSERT INTO private.whatsapp_envios (shop_id, external_id, situacao)
  VALUES (_shop_id, v_chave, 'reservado')
  ON CONFLICT (shop_id, external_id) DO NOTHING;
  IF FOUND THEN
    RETURN QUERY SELECT 'reservado'::text, NULL::text, 1;
    RETURN;
  END IF;

  SELECT e.* INTO v
    FROM private.whatsapp_envios AS e
   WHERE e.shop_id = _shop_id AND e.external_id = v_chave
   FOR UPDATE;

  IF v.situacao = 'enviado' THEN
    RETURN QUERY SELECT 'enviado'::text, v.provider_message_id, v.tentativas;
  ELSIF v.situacao = 'falhou'
     OR (v.situacao = 'reservado' AND v.reservado_em <= now() - interval '10 minutes') THEN
    -- falha definitiva anterior (nada saiu), ou reserva vencida sem desfecho
    -- (o processo caiu antes de registrar): esta chamada pode tentar de novo
    UPDATE private.whatsapp_envios AS e
       SET situacao = 'reservado',
           motivo = NULL,
           tentativas = e.tentativas + 1,
           reservado_em = now(),
           atualizado_em = now()
     WHERE e.shop_id = _shop_id AND e.external_id = v_chave;
    RETURN QUERY SELECT 'reservado'::text, NULL::text, v.tentativas + 1;
  ELSE
    -- reservado recente, enviando (POST pode estar em voo) ou incerto
    RETURN QUERY SELECT 'em_andamento'::text, NULL::text, v.tentativas;
  END IF;
END;
$$;

-- Logo ANTES do POST: 'reservado' -> 'enviando', só para a MESMA tentativa e
-- com a reserva ainda válida (< 10 min). false = a reserva venceu e foi
-- retomada por outra chamada (ou mudou): quem chamou NÃO envia.
CREATE OR REPLACE FUNCTION public.brizu_whatsapp_iniciar_envio(
  _shop_id uuid, _external_id text, _tentativa integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  UPDATE private.whatsapp_envios AS e
     SET situacao = 'enviando', atualizado_em = now()
   WHERE e.shop_id = _shop_id
     AND e.external_id = btrim(coalesce(_external_id, ''))
     AND e.situacao = 'reservado'
     AND e.tentativas = _tentativa
     AND e.reservado_em > now() - interval '10 minutes';
  RETURN FOUND;
END;
$$;

-- O provedor confirmou o envio: grava o id. Idempotente para o mesmo id;
-- outro id para a mesma chave é conflito.
CREATE OR REPLACE FUNCTION public.brizu_whatsapp_concluir_envio(
  _shop_id uuid, _external_id text, _provider_message_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_chave text := btrim(coalesce(_external_id, ''));
  v_id text := NULLIF(btrim(coalesce(_provider_message_id, '')), '');
  v private.whatsapp_envios%ROWTYPE;
BEGIN
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'whatsapp_envio_recibo_obrigatorio' USING ERRCODE = '22023';
  END IF;
  SELECT e.* INTO v
    FROM private.whatsapp_envios AS e
   WHERE e.shop_id = _shop_id AND e.external_id = v_chave
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'whatsapp_envio_sem_reserva' USING ERRCODE = '55000';
  END IF;
  IF v.situacao = 'enviado' THEN
    IF v.provider_message_id = v_id THEN RETURN true; END IF;
    RAISE EXCEPTION 'whatsapp_envio_recibo_conflitante' USING ERRCODE = '23505';
  END IF;
  -- de 'enviando'/'reservado' (o envio acabou de sair) ou de 'incerto' (a
  -- reconciliação achou o recibo); de 'falhou', não: nada saiu
  IF v.situacao = 'falhou' THEN
    RAISE EXCEPTION 'whatsapp_envio_sem_reserva' USING ERRCODE = '55000';
  END IF;
  UPDATE private.whatsapp_envios AS e
     SET situacao = 'enviado', provider_message_id = v_id, motivo = NULL, atualizado_em = now()
   WHERE e.shop_id = _shop_id AND e.external_id = v_chave;
  RETURN true;
END;
$$;

-- Falha DEFINITIVA (o provedor recusou; nada saiu): libera a chave. Só sai de
-- 'reservado'; um envio já confirmado nunca é liberado.
CREATE OR REPLACE FUNCTION public.brizu_whatsapp_liberar_envio(
  _shop_id uuid, _external_id text, _motivo text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  UPDATE private.whatsapp_envios AS e
     SET situacao = 'falhou',
         motivo = left(coalesce(NULLIF(_motivo, ''), 'falha_definitiva'), 300),
         atualizado_em = now()
   WHERE e.shop_id = _shop_id
     AND e.external_id = btrim(coalesce(_external_id, ''))
     AND e.situacao IN ('reservado', 'enviando')
  RETURNING true;
$$;

-- Desfecho INCERTO (rede caiu, 5xx, recibo ausente): pode ter saído. Sai de
-- 'reservado'/'enviando' e nunca vence: a chave não é reenviada sozinha.
CREATE OR REPLACE FUNCTION public.brizu_whatsapp_marcar_incerto(
  _shop_id uuid, _external_id text, _motivo text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  UPDATE private.whatsapp_envios AS e
     SET situacao = 'incerto',
         motivo = left(coalesce(NULLIF(_motivo, ''), 'desfecho_incerto'), 300),
         atualizado_em = now()
   WHERE e.shop_id = _shop_id
     AND e.external_id = btrim(coalesce(_external_id, ''))
     AND e.situacao IN ('reservado', 'enviando')
  RETURNING true;
$$;

-- Liberação MANUAL de uma chave incerta ou parada em 'enviando' (o processo
-- caiu no meio do POST), depois de conferir fora que nada saiu.
CREATE OR REPLACE FUNCTION public.brizu_whatsapp_liberar_incerto(
  _shop_id uuid, _external_id text, _motivo text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF NULLIF(btrim(coalesce(_motivo, '')), '') IS NULL THEN
    RAISE EXCEPTION 'whatsapp_envio_motivo_obrigatorio' USING ERRCODE = '22023';
  END IF;
  UPDATE private.whatsapp_envios AS e
     SET situacao = 'falhou',
         motivo = left('liberado_manualmente: ' || btrim(_motivo), 300),
         atualizado_em = now()
   WHERE e.shop_id = _shop_id
     AND e.external_id = btrim(coalesce(_external_id, ''))
     AND e.situacao IN ('incerto', 'enviando');
  RETURN FOUND;
END;
$$;

-- Envio de campanha que NÃO saiu (motivo passageiro): limpa o início da entrega
-- para uma nova tentativa ('devolvido'); no teto de tentativas, o destinatário
-- falha ('falhou'); destinatário que não está em envio -> 'nada'. Quem chama
-- (o consumidor) cuida do status do evento no outbox.
CREATE OR REPLACE FUNCTION public.brizu_campanha_devolver_a_fila(
  _recipient_id uuid, _outbox_event_id uuid, _motivo text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_outbox public.outbox_events%ROWTYPE;
  v_status text;
BEGIN
  SELECT outbox.* INTO v_outbox
    FROM public.outbox_events AS outbox
    JOIN public.whatsapp_campaign_recipients AS recipient
      ON recipient.outbox_event_id = outbox.id
     AND recipient.id = _recipient_id
     AND recipient.shop_id = outbox.tenant_id
   WHERE outbox.id = _outbox_event_id
     AND outbox.aggregate_id = _recipient_id
     AND outbox.event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
   FOR UPDATE OF outbox;
  IF NOT FOUND THEN RETURN 'nada'; END IF;
  SELECT recipient.status INTO v_status
    FROM public.whatsapp_campaign_recipients AS recipient
   WHERE recipient.id = _recipient_id
   FOR UPDATE;
  IF v_status <> 'processing' THEN RETURN 'nada'; END IF;

  IF v_outbox.attempt_count + 1 >= least(coalesce(v_outbox.max_attempts, 5), 5) THEN
    PERFORM public.dz23_fail_whatsapp_campaign_delivery(
      _recipient_id, _outbox_event_id,
      left('sem_envio_apos_tentativas: ' || coalesce(NULLIF(_motivo, ''), 'motivo_passageiro'), 500));
    RETURN 'falhou';
  END IF;

  UPDATE public.outbox_events AS outbox
     SET delivery_started_at = NULL
   WHERE outbox.id = _outbox_event_id;
  RETURN 'devolvido';
END;
$$;

-- Fecha ou devolve à fila as entregas de campanha largadas pelo worker (ver o
-- cabeçalho). Devolve quantas tratou. Seguro de repetir; nunca reenvia.
CREATE OR REPLACE FUNCTION public.brizu_reconciliar_campanhas_whatsapp(_limite integer DEFAULT 100)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  r record;
  v_tratadas integer := 0;
  v_teto boolean;
BEGIN
  FOR r IN
    SELECT recipient.id, recipient.outbox_event_id, recipient.shop_id,
           recipient.status AS destinatario,
           outbox.attempt_count, outbox.max_attempts,
           envio.situacao, envio.provider_message_id, envio.motivo, envio.reservado_em,
           envio.atualizado_em
      FROM public.whatsapp_campaign_recipients AS recipient
      JOIN public.outbox_events AS outbox
        ON outbox.id = recipient.outbox_event_id
       AND outbox.tenant_id = recipient.shop_id
       AND outbox.aggregate_id = recipient.id
      LEFT JOIN private.whatsapp_envios AS envio
        ON envio.shop_id = recipient.shop_id
       AND envio.external_id = 'campaign-recipient:' || recipient.id::text
     WHERE outbox.event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
       AND outbox.status = 'PROCESSING'
       -- só o que o worker já largou (a reserva do outbox venceu)
       AND outbox.lease_expires_at < now()
       AND (
         -- destinatário já resolvido com o evento preso
         recipient.status IN ('sent', 'delivered', 'read', 'failed', 'skipped')
         OR (
           recipient.status = 'processing'
           AND outbox.delivery_started_at IS NOT NULL
           AND (
             envio.situacao IN ('enviado', 'falhou')
             OR envio.situacao IS NULL
             OR (envio.situacao = 'reservado' AND envio.reservado_em <= now() - interval '10 minutes')
             OR (envio.situacao IN ('incerto', 'enviando') AND envio.atualizado_em <= now() - interval '24 hours')
           )
         )
       )
     ORDER BY outbox.delivery_started_at NULLS FIRST
     LIMIT greatest(1, least(coalesce(_limite, 100), 500))
     FOR UPDATE OF recipient, outbox SKIP LOCKED
  LOOP
    -- erro numa linha não derruba a reconciliação das outras
    BEGIN
      IF r.destinatario = 'processing' AND r.situacao IN ('enviado', 'incerto', 'enviando') THEN
        IF r.situacao = 'enviado' THEN
          PERFORM public.dz23_ack_whatsapp_campaign_delivery(r.id, r.outbox_event_id, r.provider_message_id);
        ELSE
          -- incerto/enviando há 24 h: falha SEM reenviar
          PERFORM public.dz23_fail_whatsapp_campaign_delivery(
            r.id, r.outbox_event_id, 'sem_confirmacao_do_provedor');
        END IF;
      ELSIF r.destinatario = 'processing' THEN
        -- sem trava, 'falhou' (nada saiu) ou reserva vencida antes do POST
        v_teto := r.attempt_count + 1 >= least(coalesce(r.max_attempts, 5), 5);
        IF NOT v_teto THEN
          UPDATE public.outbox_events AS outbox
             SET status = 'PENDING',
                 delivery_started_at = NULL,
                 attempt_count = outbox.attempt_count + 1,
                 next_attempt_at = now() + interval '1 minute',
                 last_error = 'reconciliado_sem_desfecho',
                 claim_token = NULL,
                 claimed_at = NULL,
                 lease_expires_at = NULL
           WHERE outbox.id = r.outbox_event_id
             AND outbox.tenant_id = r.shop_id
             AND outbox.status = 'PROCESSING';
          v_tratadas := v_tratadas + 1;
          CONTINUE;
        END IF;
        PERFORM public.dz23_fail_whatsapp_campaign_delivery(
          r.id, r.outbox_event_id, 'reconciliado_sem_desfecho_apos_tentativas');
      END IF;
      UPDATE public.outbox_events AS outbox
         SET status = 'DELIVERED',
             processed_at = coalesce(outbox.processed_at, transaction_timestamp()),
             last_error = NULL,
             claim_token = NULL,
             claimed_at = NULL,
             lease_expires_at = NULL
       WHERE outbox.id = r.outbox_event_id
         AND outbox.tenant_id = r.shop_id
         AND outbox.status = 'PROCESSING';
      v_tratadas := v_tratadas + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'reconciliação da entrega % falhou: %', r.id, SQLERRM;
    END;
  END LOOP;
  RETURN v_tratadas;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_whatsapp_reservar_envio(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_whatsapp_iniciar_envio(uuid, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_whatsapp_concluir_envio(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_whatsapp_liberar_envio(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_whatsapp_marcar_incerto(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_whatsapp_liberar_incerto(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_reconciliar_campanhas_whatsapp(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_campanha_devolver_a_fila(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_whatsapp_reservar_envio(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_whatsapp_iniciar_envio(uuid, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_whatsapp_concluir_envio(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_whatsapp_liberar_envio(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_whatsapp_marcar_incerto(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_whatsapp_liberar_incerto(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_reconciliar_campanhas_whatsapp(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_campanha_devolver_a_fila(uuid, uuid, text) TO service_role;

COMMIT;
