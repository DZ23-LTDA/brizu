-- Fila de Contatos do Google sem pedido pendente duplicado (decisão do
-- orquestrador, 2026-12-03).
--
-- Antes: a importação da loja (brizu_enfileirar_contatos_da_loja) pega só a
-- trava da LOJA e a fila por cliente (private.brizu_enfileirar_contato_google,
-- usada pelo gatilho e pelas recuperações da rotina) pega só a trava do
-- CLIENTE. Rodando juntas (o retorno do OAuth importa a loja enquanto a rotina
-- de 2 em 2 min recupera um cliente), nenhuma via o pendente ainda não
-- confirmado da outra e o mesmo cliente ficava com DOIS pedidos PENDING
-- (provado com duas conexões em tests/sql/google-contatos-concorrencia.sh).
-- Não havia índice único de pendente.
--
-- Agora, valendo para qualquer chamador:
--   * índice único parcial outbox_google_contacts_pendente_uidx: um só
--     pendente por (loja, cliente, tipo) no canal google_contacts;
--   * as duas funções inserem com ON CONFLICT DO NOTHING contra esse índice
--     (a segunda inserção ESPERA a primeira confirmar e então não insere),
--     mantendo as travas que já existiam; o evento de domínio que ficaria sem
--     pedido é apagado na mesma transação (não fica evento solto);
--   * antes do índice, os pendentes duplicados que já existam são encerrados
--     sem apagar: fica o mais antigo e os outros viram DEAD_LETTER com
--     last_error = 'pendente_duplicado_obsoleto' (a tabela não tem status de
--     cancelado). A fila fica travada para escrita (SHARE ROW EXCLUSIVE) da
--     limpeza até o índice, para nenhum duplicado novo entrar no meio.
--
--   * nova tentativa do consumidor (PROCESSING -> PENDING) quando já existe um
--     pendente MAIS NOVO do mesmo cliente (o gatilho do cliente enfileira
--     durante o processamento, de propósito): em vez de estourar o índice, a
--     tentativa antiga é encerrada (DEAD_LETTER, 'substituido_por_pedido_novo');
--     o pendente novo lê os dados atuais do cliente e cobre a mudança. Feito no
--     banco (gatilho BEFORE UPDATE só do canal google_contacts), sem mexer no
--     consumidor da fila. O gatilho pega a trava do cliente antes de conferir,
--     então espera o gatilho do cliente ou a recuperação que estejam inserindo
--     um pendente agora. Resta uma janela estreita (o gatilho do cliente que
--     NÃO pegou a trava porque outra transação a segurava): aí a nova tentativa
--     falha com 23505, o evento fica em PROCESSING e é retomado quando o prazo
--     vence; nada se perde nem duplica.
--
-- Trava com prazo: se a fila estiver ocupada por mais de 10 s para pegar a trava,
-- ou se a limpeza ou o índice passarem de 30 s, a migração falha inteira (nada
-- muda) em vez de deixar o enfileiramento esperando sem limite. Enquanto roda,
-- as escritas na outbox_events esperam: aplicar em produção em janela de pouco
-- movimento (pendência de deploy no BRIZU-DESEMBARACO.md).
--
-- Sem mudança de assinatura nem de permissões das funções públicas (CREATE OR
-- REPLACE mantém os GRANTs): scripts/cutover/reconciliar-acl-funcoes.sql não
-- muda. A função nova do gatilho é do schema private, sem EXECUTE para anon,
-- authenticated nem PUBLIC.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '30s';
LOCK TABLE public.outbox_events IN SHARE ROW EXCLUSIVE MODE;

WITH duplicados AS (
  SELECT o.id,
         row_number() OVER (
           PARTITION BY o.tenant_id, o.aggregate_id, o.event_type
           ORDER BY o.created_at, o.id
         ) AS n
    FROM public.outbox_events AS o
   WHERE o.channel = 'google_contacts'
     AND o.status = 'PENDING'
)
UPDATE public.outbox_events AS o
   SET status = 'DEAD_LETTER',
       last_error = 'pendente_duplicado_obsoleto',
       processed_at = clock_timestamp(),
       claim_token = NULL,
       lease_expires_at = NULL
  FROM duplicados AS d
 WHERE o.id = d.id
   AND d.n > 1;

CREATE UNIQUE INDEX IF NOT EXISTS outbox_google_contacts_pendente_uidx
  ON public.outbox_events (tenant_id, aggregate_id, event_type)
  WHERE channel = 'google_contacts' AND status = 'PENDING';

-- Nova tentativa (volta a PENDING) com um pendente mais novo do mesmo cliente
-- já na fila: a antiga sai como substituída em vez de estourar o índice.
CREATE OR REPLACE FUNCTION private.brizu_contato_google_tentativa_substituida()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  -- A mesma trava por cliente que o gatilho do cliente e a recuperação seguram
  -- da conferência até confirmar a inserção do pendente: espera quem estiver
  -- inserindo agora e só então confere (vê o pendente que acabou de entrar).
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-contato:' || NEW.aggregate_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.outbox_events AS o
     WHERE o.channel = 'google_contacts'
       AND o.status = 'PENDING'
       AND o.tenant_id = NEW.tenant_id
       AND o.aggregate_id = NEW.aggregate_id
       AND o.event_type = NEW.event_type
       AND o.id <> NEW.id
  ) THEN
    NEW.status := 'DEAD_LETTER';
    NEW.last_error := 'substituido_por_pedido_novo';
    NEW.processed_at := clock_timestamp();
    NEW.claim_token := NULL;
    NEW.lease_expires_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_contato_google_tentativa_substituida() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS brizu_contato_google_tentativa_substituida ON public.outbox_events;
CREATE TRIGGER brizu_contato_google_tentativa_substituida
  BEFORE UPDATE OF status ON public.outbox_events
  FOR EACH ROW
  WHEN (NEW.channel = 'google_contacts'
        AND NEW.status = 'PENDING'
        AND OLD.status IS DISTINCT FROM 'PENDING')
  EXECUTE FUNCTION private.brizu_contato_google_tentativa_substituida();

CREATE OR REPLACE FUNCTION private.brizu_enfileirar_contato_google(
  p_shop uuid,
  p_client uuid,
  p_professional uuid,
  p_so_sem_ativo boolean DEFAULT false
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_evento uuid;
  v_ocupado boolean := false;
BEGIN
  -- Cliente precisa ser desta loja (nunca gera pedido com loja trocada).
  IF NOT EXISTS (SELECT 1 FROM public.clients WHERE id = p_client AND shop_id = p_shop) THEN
    RETURN false;
  END IF;
  -- Uma decisão por cliente de cada vez (gatilho, importação e recuperação).
  -- O GATILHO (salvar cliente) nunca espera: se a rotina está com este
  -- cliente agora, segue sem a conferência abaixo. Importação e recuperação
  -- podem esperar. O índice único de pendente decide no fim: nunca há dois.
  IF p_so_sem_ativo THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('brizu-contato:' || p_client::text, 0));
  ELSIF NOT pg_try_advisory_xact_lock(hashtextextended('brizu-contato:' || p_client::text, 0)) THEN
    v_ocupado := true;
  END IF;
  IF NOT v_ocupado AND EXISTS (
    SELECT 1 FROM public.outbox_events
     WHERE channel = 'google_contacts'
       AND aggregate_id = p_client
       AND (status = 'PENDING' OR (p_so_sem_ativo AND status = 'PROCESSING'))
  ) THEN
    RETURN false;
  END IF;

  INSERT INTO public.domain_events
    (tenant_id, aggregate_type, aggregate_id, event_type, source, payload)
  VALUES
    (p_shop, 'client', p_client, 'CLIENT_UPSERTED', 'db_trigger',
     jsonb_build_object('client_id', p_client))
  RETURNING id INTO v_evento;

  -- Já há pedido pendente deste cliente (inclusive um que outra transação
  -- acabou de confirmar: a inserção espera por ela): não duplica.
  INSERT INTO public.outbox_events
    (tenant_id, event_id, event_type, aggregate_id, channel, payload)
  VALUES
    (p_shop, v_evento, 'CLIENT_UPSERTED', p_client, 'google_contacts',
     jsonb_build_object('client_id', p_client, 'professional_id', p_professional))
  ON CONFLICT (tenant_id, aggregate_id, event_type)
    WHERE channel = 'google_contacts' AND status = 'PENDING'
  DO NOTHING;
  IF NOT FOUND THEN
    DELETE FROM public.domain_events WHERE id = v_evento;
    RETURN false;
  END IF;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_enfileirar_contatos_da_loja(
  p_professional uuid,
  p_limite integer DEFAULT 1000
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_shop uuid;
  v_prof uuid;
  v_conta text;
  v_limite integer := greatest(1, least(coalesce(p_limite, 1000), 5000));
  v_total integer := 0;
  v_alvo integer := 0;
  v_eventos uuid[];
BEGIN
  SELECT p.shop_id INTO v_shop FROM public.professionals AS p WHERE p.id = p_professional;
  IF v_shop IS NULL THEN
    RETURN 0;
  END IF;
  -- Importação já concluída: nada a fazer (chamada barata, pode repetir).
  IF EXISTS (
    SELECT 1 FROM public.professional_calendar_tokens
     WHERE professional_id = p_professional AND provider = 'google'
       AND contatos_importados_em IS NOT NULL
  ) THEN
    RETURN 0;
  END IF;
  v_prof := private.brizu_profissional_contatos_google(v_shop);
  IF v_prof IS DISTINCT FROM p_professional THEN
    -- Não é o profissional do dono: nada a importar (e não tentar de novo).
    UPDATE public.professional_calendar_tokens
       SET contatos_importados_em = clock_timestamp()
     WHERE professional_id = p_professional AND provider = 'google'
       AND contatos_importados_em IS NULL;
    RETURN 0;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-contatos:' || v_shop::text, 0));
  v_conta := private.brizu_conta_google(v_prof);

  WITH alvo AS (
    SELECT c.id
      FROM public.clients AS c
      LEFT JOIN public.client_google_contacts AS g ON g.client_id = c.id
     WHERE c.shop_id = v_shop
       AND c.archived_at IS NULL
       -- sem contato, contato nunca confirmado (tentativa que falhou de vez),
       -- ou contato em OUTRA conta/profissional (trocou de conta), ou contato
       -- desatualizado (cliente alterado depois da última sincronização — por
       -- exemplo enquanto o Google estava desconectado)
       AND (g.client_id IS NULL
            OR g.resource_name IS NULL
            OR g.professional_id IS DISTINCT FROM v_prof
            OR g.conta_google IS DISTINCT FROM v_conta
            OR g.synced_at IS NULL
            OR g.synced_at < c.updated_at - interval '1 minute')
       AND (coalesce(btrim(c.name), '') <> ''
            OR coalesce(btrim(c.phone), '') <> ''
            OR coalesce(btrim(c.email), '') <> '')
       AND NOT EXISTS (
         SELECT 1 FROM public.outbox_events AS o
          WHERE o.channel = 'google_contacts'
            AND o.aggregate_id = c.id
            -- nem pendente nem em processamento (o preso por prazo vencido é
            -- liberado pela recuperação da rotina agendada)
            AND o.status IN ('PENDING', 'PROCESSING')
       )
     ORDER BY c.id
     LIMIT v_limite
  ),
  ev AS (
    INSERT INTO public.domain_events
      (tenant_id, aggregate_type, aggregate_id, event_type, source, payload)
    SELECT v_shop, 'client', alvo.id, 'CLIENT_UPSERTED', 'db_backfill',
           jsonb_build_object('client_id', alvo.id)
      FROM alvo
    RETURNING id, aggregate_id
  ),
  ob AS (
    -- cliente que ganhou pedido pendente por outro caminho no meio (a
    -- inserção espera a outra transação confirmar): não duplica
    INSERT INTO public.outbox_events
      (tenant_id, event_id, event_type, aggregate_id, channel, payload)
    SELECT v_shop, ev.id, 'CLIENT_UPSERTED', ev.aggregate_id, 'google_contacts',
           jsonb_build_object('client_id', ev.aggregate_id, 'professional_id', v_prof)
      FROM ev
    ON CONFLICT (tenant_id, aggregate_id, event_type)
      WHERE channel = 'google_contacts' AND status = 'PENDING'
    DO NOTHING
    RETURNING event_id
  )
  SELECT (SELECT count(*) FROM ev), (SELECT count(*) FROM ob),
         (SELECT array_agg(ev.id) FROM ev WHERE ev.id NOT IN (SELECT event_id FROM ob))
    INTO v_alvo, v_total, v_eventos;

  -- O evento de domínio de quem não ganhou pedido não fica solto.
  IF v_eventos IS NOT NULL THEN
    DELETE FROM public.domain_events WHERE id = ANY (v_eventos);
  END IF;

  -- Lote incompleto = não sobrou ninguém: importação concluída.
  IF v_alvo < v_limite THEN
    UPDATE public.professional_calendar_tokens
       SET contatos_importados_em = clock_timestamp()
     WHERE professional_id = v_prof AND provider = 'google';
  END IF;
  RETURN v_total;
END;
$$;

COMMIT;
