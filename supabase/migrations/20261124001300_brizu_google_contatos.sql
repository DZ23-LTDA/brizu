-- Brizu: cada cliente da loja fica salvo nos Contatos do Google do dono.
--
-- Quando o dono conectou o Google (com o escopo de Contatos), todo cliente
-- novo ou alterado (nome, telefone, e-mail) entra na fila (outbox, canal
-- 'google_contacts'). O processador da fila chama a People API e guarda o
-- vínculo cliente → contato em client_google_contacts. Ao conectar, TODOS os
-- clientes que já existiam também entram na fila; se essa importação falhar,
-- uma rotina agendada conclui depois.
--
-- Regra de ouro: a sincronização nunca impede salvar um cliente. Qualquer
-- falha no gatilho vira só um aviso no log do banco.

-- O tipo de evento CLIENT_UPSERTED é criado na migração anterior
-- (20261124001250), separada de propósito.

CREATE TABLE IF NOT EXISTS public.client_google_contacts (
  client_id uuid PRIMARY KEY REFERENCES public.clients (id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  professional_id uuid NOT NULL REFERENCES public.professionals (id) ON DELETE CASCADE,
  -- people/c123… ; nulo enquanto um processador reservou e ainda está criando.
  resource_name text,
  -- Conta Google (e-mail) onde o contato está. Trocou de conta → reconcilia.
  conta_google text NOT NULL DEFAULT '',
  etag text,
  reservado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  synced_at timestamptz
);

ALTER TABLE public.client_google_contacts
  ADD COLUMN IF NOT EXISTS conta_google text NOT NULL DEFAULT '';
-- "Senha" da reserva: muda a cada nova reserva. Toda gravação do processador
-- exige a senha que recebeu; resposta atrasada de uma reserva antiga (ex.: da
-- conta Google anterior) não altera nem apaga a reserva atual.
ALTER TABLE public.client_google_contacts
  ADD COLUMN IF NOT EXISTS reserva uuid NOT NULL DEFAULT gen_random_uuid();

-- Recuperação de gatilho perdido varre só clientes alterados recentemente.
CREATE INDEX IF NOT EXISTS clients_updated_at_idx ON public.clients (updated_at);

CREATE INDEX IF NOT EXISTS client_google_contacts_shop_idx
  ON public.client_google_contacts (shop_id);

-- SEM índice único de "um pendente por cliente": o reenvio da fila volta um
-- pedido de PROCESSING para PENDING e colidiria com um pedido novo do mesmo
-- cliente (quebrando o lote inteiro da fila). A regra "um pendente por
-- cliente" fica na trava por cliente + conferência em
-- brizu_enfileirar_contato_google; um pedido a mais, se escapar, é inofensivo
-- (a reserva do vínculo faz o segundo só atualizar ou esperar).
DROP INDEX IF EXISTS public.outbox_google_contacts_pendente_uidx;
CREATE INDEX IF NOT EXISTS outbox_google_contacts_cliente_idx
  ON public.outbox_events (aggregate_id, status)
  WHERE channel = 'google_contacts';

-- Conta Google atual do profissional (vazio se desconhecida).
CREATE OR REPLACE FUNCTION private.brizu_conta_google(p_professional uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT coalesce(lower(btrim(t.email)), '')
    FROM public.professional_calendar_tokens AS t
   WHERE t.professional_id = p_professional AND t.provider = 'google';
$$;

-- Só o servidor (service_role) lê e grava; ninguém pelo navegador.
ALTER TABLE public.client_google_contacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_google_contacts FROM anon, authenticated;
-- Só o servidor (service_role) lê e grava o vínculo. Sem este GRANT o
-- processador recebe "permission denied" (o default do banco não cobre).
GRANT SELECT, INSERT, UPDATE, DELETE ON public.client_google_contacts TO service_role;

-- Importação dos clientes antigos: feita (data) ou pendente (nulo).
ALTER TABLE public.professional_calendar_tokens
  ADD COLUMN IF NOT EXISTS contatos_importados_em timestamptz;

-- Profissional do DONO da loja com Google conectado e escopo de Contatos.
-- Exige refresh_token_enc: o escopo de Contatos só passou a ser pedido nesta
-- versão, e storeGoogleTokens SEMPRE grava o token criptografado (e zera o
-- texto puro). Um token antigo só em texto puro nunca tem esse escopo; e o
-- getValidAccessToken não renova pelo texto puro. A verificação de deploy
-- (deploy-rotinas-agendadas.sql) bloqueia se existir conexão com Contatos
-- sem token criptografado, então esse estado não passa em silêncio.
CREATE OR REPLACE FUNCTION private.brizu_profissional_contatos_google(p_shop uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT p.id
    FROM public.shops AS s
    JOIN public.professionals AS p
      ON p.shop_id = s.id AND p.user_id = s.owner_id
    JOIN public.professional_calendar_tokens AS t
      ON t.professional_id = p.id AND t.provider = 'google'
   WHERE s.id = p_shop
     AND t.state = 'CONNECTED'
     AND t.refresh_token_enc IS NOT NULL
     AND 'https://www.googleapis.com/auth/contacts' = ANY (string_to_array(coalesce(t.scope, ''), ' '))
   ORDER BY p.created_at
   LIMIT 1;
$$;

-- Põe um cliente na fila (sem duplicar se já houver um pendente para ele).
DROP FUNCTION IF EXISTS private.brizu_enfileirar_contato_google(uuid, uuid, uuid);
-- p_so_sem_ativo = true (recuperações): não enfileira se já houver pedido
-- PENDENTE ou EM PROCESSAMENTO. O gatilho usa false: uma alteração durante o
-- processamento precisa de um novo pedido com os dados novos.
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
  -- cliente agora, enfileira mesmo assim, sem a conferência abaixo — toda
  -- alteração vira pedido (um pedido a mais é inofensivo: a reserva do vínculo
  -- faz o segundo só atualizar). Importação e recuperação podem esperar.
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

  INSERT INTO public.outbox_events
    (tenant_id, event_id, event_type, aggregate_id, channel, payload)
  VALUES
    (p_shop, v_evento, 'CLIENT_UPSERTED', p_client, 'google_contacts',
     jsonb_build_object('client_id', p_client, 'professional_id', p_professional));
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_gatilho_contato_google()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_prof uuid;
BEGIN
  IF NEW.archived_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.name IS NOT DISTINCT FROM OLD.name
     AND NEW.phone IS NOT DISTINCT FROM OLD.phone
     AND NEW.email IS NOT DISTINCT FROM OLD.email
     AND OLD.archived_at IS NULL THEN
    RETURN NEW;
  END IF;
  IF coalesce(btrim(NEW.name), '') = ''
     AND coalesce(btrim(NEW.phone), '') = ''
     AND coalesce(btrim(NEW.email), '') = '' THEN
    RETURN NEW;
  END IF;

  BEGIN
    v_prof := private.brizu_profissional_contatos_google(NEW.shop_id);
    IF v_prof IS NOT NULL THEN
      PERFORM private.brizu_enfileirar_contato_google(NEW.shop_id, NEW.id, v_prof);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- Nunca impedir salvar o cliente por causa do Google.
    RAISE WARNING 'brizu_contato_google: fila falhou (%): %', SQLSTATE, SQLERRM;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS brizu_contato_google ON public.clients;
CREATE TRIGGER brizu_contato_google
  AFTER INSERT OR UPDATE OF name, phone, email, archived_at ON public.clients
  FOR EACH ROW
  EXECUTE FUNCTION private.brizu_gatilho_contato_google();

-- Ao conectar o Google: põe na fila TODOS os clientes que já existiam e ainda
-- não têm contato (numa instrução só, sem duplicar quem já está na fila) e
-- marca a importação como feita. Só o profissional do dono, com escopo de
-- Contatos, alimenta os contatos; para qualquer outro não faz nada.
-- Em LOTES (p_limite clientes por chamada): devolve quantos entraram na fila
-- e só marca a importação como feita quando não sobra ninguém. A rotina
-- agendada chama de novo até terminar. Trava por loja: duas importações da
-- mesma loja nunca rodam juntas.
DROP FUNCTION IF EXISTS public.brizu_enfileirar_contatos_da_loja(uuid);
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
    INSERT INTO public.outbox_events
      (tenant_id, event_id, event_type, aggregate_id, channel, payload)
    SELECT v_shop, ev.id, 'CLIENT_UPSERTED', ev.aggregate_id, 'google_contacts',
           jsonb_build_object('client_id', ev.aggregate_id, 'professional_id', v_prof)
      FROM ev
    RETURNING event_id
  )
  SELECT (SELECT count(*) FROM ev), (SELECT count(*) FROM ob)
    INTO v_alvo, v_total;

  -- Lote incompleto = não sobrou ninguém: importação concluída.
  IF v_alvo < v_limite THEN
    UPDATE public.professional_calendar_tokens
       SET contatos_importados_em = clock_timestamp()
     WHERE professional_id = v_prof AND provider = 'google';
  END IF;
  RETURN v_alvo;
END;
$$;

-- Reconectar (novo token, outro escopo ou outra conta) pede nova importação.
CREATE OR REPLACE FUNCTION private.brizu_token_google_reimportar()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  IF TG_OP = 'INSERT'
     OR NEW.state IS DISTINCT FROM OLD.state
     OR NEW.scope IS DISTINCT FROM OLD.scope
     OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.refresh_token_enc IS DISTINCT FROM OLD.refresh_token_enc THEN
    NEW.contatos_importados_em := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS brizu_token_google_reimportar ON public.professional_calendar_tokens;
CREATE TRIGGER brizu_token_google_reimportar
  BEFORE INSERT OR UPDATE OF state, scope, email, refresh_token_enc
  ON public.professional_calendar_tokens
  FOR EACH ROW
  EXECUTE FUNCTION private.brizu_token_google_reimportar();

-- Rotina agendada: conclui importações que não terminaram (falha no retorno
-- do Google, queda do servidor...). Só SQL, sem chamada externa.
-- p_varredura_completa: a rodada de 2 em 2 minutos olha só os clientes
-- alterados nos últimos 2 dias (barato). Uma vez por dia roda a varredura
-- COMPLETA (sem janela), para nenhum cliente ficar de fora se o gatilho falhou
-- por mais tempo (banco fora, erro de esquema). Quem já está em dia não entra.
DROP FUNCTION IF EXISTS public.brizu_importar_contatos_pendentes();
CREATE OR REPLACE FUNCTION public.brizu_importar_contatos_pendentes(
  p_varredura_completa boolean DEFAULT false
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  r record;
  v_total integer := 0;
  v_dono uuid;
BEGIN
  -- Uma rodada por vez (a de 2 em 2 min e a varredura diária não se sobrepõem):
  -- se outra está em curso, esta sai sem fazer nada.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('brizu-importar-contatos-google', 0)) THEN
    RETURN 0;
  END IF;
  -- Desconexão presa: o processo caiu no meio (a desconexão dura no máximo
  -- ~2 min). Depois de 10 min sem concluir, a conexão volta a CONNECTED; se o
  -- Google já tinha revogado, a próxima renovação marca vencida e a tela pede
  -- para conectar de novo.
  UPDATE public.professional_calendar_tokens
     SET state = 'CONNECTED', updated_at = clock_timestamp()
   WHERE provider = 'google'
     AND state = 'DISCONNECTING'
     AND updated_at < clock_timestamp() - interval '10 minutes';
  FOR r IN
    SELECT t.professional_id
      FROM public.professional_calendar_tokens AS t
     WHERE t.provider = 'google'
       AND t.state = 'CONNECTED'
       AND t.contatos_importados_em IS NULL
       AND 'https://www.googleapis.com/auth/contacts' = ANY (string_to_array(coalesce(t.scope, ''), ' '))
     LIMIT 50
  LOOP
    BEGIN
      -- Um lote por loja a cada rodada (não segura a fila de ninguém);
      -- a função marca concluída quando não sobra cliente.
      v_total := v_total + public.brizu_enfileirar_contatos_da_loja(r.professional_id, 1000);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'brizu_importar_contatos: % falhou (%)', r.professional_id, SQLSTATE;
    END;
  END LOOP;

  -- Recuperação 1: processador caiu no meio (evento preso em PROCESSING com
  -- prazo vencido há 5 min). Encerra esse evento (um processador atrasado não
  -- consegue mais gravar o estado, pois exige PROCESSING) e põe o cliente de
  -- novo na fila. A reserva reconcilia pelo marcador: nunca duplica contato.
  FOR r IN
    SELECT o.id, o.tenant_id, o.aggregate_id,
           -- só repõe cliente ativo da MESMA loja do evento (nunca cruza lojas)
           (c.id IS NOT NULL AND c.archived_at IS NULL) AS ativo
      FROM public.outbox_events AS o
      LEFT JOIN public.clients AS c
        ON c.id = o.aggregate_id AND c.shop_id = o.tenant_id
     WHERE o.channel = 'google_contacts'
       AND o.status = 'PROCESSING'
       AND coalesce(o.lease_expires_at, o.claimed_at, o.created_at)
           < clock_timestamp() - interval '5 minutes'
     ORDER BY o.created_at
     LIMIT 500
     FOR UPDATE OF o SKIP LOCKED
  LOOP
    -- Cliente arquivado, removido ou de outra loja: não há o que repor. O
    -- evento sai de PROCESSING com motivo próprio (nunca fica preso).
    IF NOT r.ativo THEN
      UPDATE public.outbox_events
         SET status = 'DEAD_LETTER',
             last_error = 'cliente_arquivado_ou_removido',
             processed_at = clock_timestamp(),
             claim_token = NULL,
             lease_expires_at = NULL
       WHERE id = r.id AND status = 'PROCESSING';
      CONTINUE;
    END IF;
    BEGIN
      v_dono := private.brizu_profissional_contatos_google(r.tenant_id);
      -- Sem dono com Contatos ligados não há para onde sincronizar agora. O
      -- evento é encerrado com motivo próprio e NADA se perde: ao reconectar,
      -- a importação em lote volta a pôr na fila todo cliente sem contato ou
      -- com contato desatualizado (synced_at anterior à última alteração).
      UPDATE public.outbox_events
         SET status = 'DEAD_LETTER',
             last_error = CASE WHEN v_dono IS NULL
                               THEN 'sem_conexao_google_volta_ao_reconectar'
                               ELSE 'prazo_vencido_recuperado' END,
             processed_at = clock_timestamp(),
             claim_token = NULL,
             lease_expires_at = NULL
       WHERE id = r.id AND status = 'PROCESSING';
      -- Encerrar e repor é TUDO OU NADA: este BEGIN/EXCEPTION é uma
      -- subtransação, então qualquer erro abaixo desfaz também o DEAD_LETTER
      -- acima e o evento continua PROCESSING para a próxima rodada.
      IF v_dono IS NOT NULL THEN
        IF private.brizu_enfileirar_contato_google(r.tenant_id, r.aggregate_id, v_dono, true) THEN
          v_total := v_total + 1;
        ELSIF NOT EXISTS (
          SELECT 1 FROM public.outbox_events
           WHERE channel = 'google_contacts'
             AND aggregate_id = r.aggregate_id
             AND status IN ('PENDING', 'PROCESSING')
        ) THEN
          -- Nenhum pedido aberto ficou no lugar: desfaz e tenta de novo depois.
          RAISE EXCEPTION 'brizu_contatos_substituto_nao_criado';
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'brizu_importar_contatos: preso % falhou (%), fica para a proxima rodada', r.id, SQLSTATE;
    END;
  END LOOP;

  -- Recuperação 3: o gatilho do cliente falhou (aviso no log) e ninguém pôs
  -- na fila. Cliente ativo alterado nos últimos 2 dias (e há mais de 5 min),
  -- de loja cujo dono tem Contatos ligados, sem vínculo — ou com contato salvo
  -- ANTES da última alteração de nome/telefone/e-mail —, sem pedido aberto e
  -- sem recusa permanente: volta para a fila. Até 500 por rodada.
  FOR r IN
    SELECT c.id AS client_id, c.shop_id
      FROM public.clients AS c
      LEFT JOIN public.client_google_contacts AS g ON g.client_id = c.id
     WHERE c.archived_at IS NULL
       -- só loja cujo dono tem Contatos ligados (filtrado ANTES do limite:
       -- lojas sem Google nunca ocupam o lote)
       AND private.brizu_profissional_contatos_google(c.shop_id) IS NOT NULL
       AND (p_varredura_completa OR c.updated_at > clock_timestamp() - interval '2 days')
       AND c.updated_at < clock_timestamp() - interval '5 minutes'
       AND (g.client_id IS NULL
            -- reservado e nunca confirmado (tentativa que caiu) há 5+ min
            OR (g.resource_name IS NULL AND g.reservado_em < clock_timestamp() - interval '5 minutes')
            OR (g.resource_name IS NOT NULL AND g.synced_at < c.updated_at - interval '1 minute'
                AND g.reservado_em < c.updated_at))
       AND (coalesce(btrim(c.name), '') <> ''
            OR coalesce(btrim(c.phone), '') <> ''
            OR coalesce(btrim(c.email), '') <> '')
       AND NOT EXISTS (
         SELECT 1 FROM public.outbox_events AS o
          WHERE o.channel = 'google_contacts'
            AND o.aggregate_id = c.id
            AND (o.status IN ('PENDING', 'PROCESSING')
                 -- já houve pedido depois da última alteração (qualquer
                 -- estado, inclusive recusa permanente): não repõe
                 OR (o.created_at > c.updated_at - interval '1 minute'))
       )
       -- explícito (mesmo predicado da recuperação 2): recusa PERMANENTE
       -- posterior à última alteração nunca volta sozinha, nem na varredura
       AND NOT EXISTS (
         SELECT 1 FROM public.outbox_events AS d
          WHERE d.channel = 'google_contacts'
            AND d.aggregate_id = c.id
            AND d.status = 'DEAD_LETTER'
            AND (d.last_error LIKE 'google_contacts_proibido_403%'
                 OR d.last_error LIKE 'google_contacts_recusado_%')
            AND d.created_at > c.updated_at - interval '1 minute'
       )
     ORDER BY c.updated_at
     LIMIT CASE WHEN p_varredura_completa THEN 5000 ELSE 500 END
  LOOP
    BEGIN
      v_dono := private.brizu_profissional_contatos_google(r.shop_id);
      IF v_dono IS NOT NULL
         AND private.brizu_enfileirar_contato_google(r.shop_id, r.client_id, v_dono, true) THEN
        v_total := v_total + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'brizu_importar_contatos: gatilho perdido % (%)', r.client_id, SQLSTATE;
    END;
  END LOOP;

  -- Recuperação 2: cliente cuja criação falhou de vez (fila esgotou as
  -- tentativas) fica com vínculo sem contato. Depois de 1 hora sem nada
  -- pendente na fila, volta para a fila (a reserva reconcilia pelo marcador,
  -- então nunca duplica). Até 500 por rodada.
  FOR r IN
    SELECT g.client_id, g.shop_id
      FROM public.client_google_contacts AS g
      JOIN public.clients AS c
        ON c.id = g.client_id AND c.shop_id = g.shop_id AND c.archived_at IS NULL
     WHERE g.resource_name IS NULL
       AND g.reservado_em < clock_timestamp() - interval '1 hour'
       AND NOT EXISTS (
         SELECT 1 FROM public.outbox_events AS o
          WHERE o.channel = 'google_contacts'
            AND o.aggregate_id = g.client_id
            AND o.status IN ('PENDING', 'PROCESSING')
       )
       -- Recusa PERMANENTE do Google (403/4xx) não volta sozinha, SEM prazo:
       -- fica na lista de falhas até o cliente ser alterado de novo (o gatilho
       -- tenta de novo), reconectar (reimporta uma vez) ou ação manual. Mesma
       -- regra da recuperação 3: vale a recusa posterior à última alteração.
       AND NOT EXISTS (
         SELECT 1 FROM public.outbox_events AS d
          WHERE d.channel = 'google_contacts'
            AND d.aggregate_id = g.client_id
            AND d.status = 'DEAD_LETTER'
            AND (d.last_error LIKE 'google_contacts_proibido_403%'
                 OR d.last_error LIKE 'google_contacts_recusado_%')
            AND d.created_at > c.updated_at - interval '1 minute'
       )
     ORDER BY g.reservado_em
     LIMIT 500
  LOOP
    BEGIN
      v_dono := private.brizu_profissional_contatos_google(r.shop_id);
      IF v_dono IS NOT NULL
         AND private.brizu_enfileirar_contato_google(r.shop_id, r.client_id, v_dono, true) THEN
        v_total := v_total + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'brizu_importar_contatos: recuperar % falhou (%)', r.client_id, SQLSTATE;
    END;
  END LOOP;
  RETURN v_total;
END;
$$;

DO $agenda$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-importar-contatos-google') THEN
      PERFORM cron.unschedule('brizu-importar-contatos-google');
    END IF;
    PERFORM cron.schedule(
      'brizu-importar-contatos-google',
      '*/2 * * * *',
      'SELECT public.brizu_importar_contatos_pendentes(false)'
    );
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-varrer-contatos-google') THEN
      PERFORM cron.unschedule('brizu-varrer-contatos-google');
    END IF;
    -- 03:17 (UTC): fora do horário de pico; varredura completa diária.
    PERFORM cron.schedule(
      'brizu-varrer-contatos-google',
      '17 3 * * *',
      'SELECT public.brizu_importar_contatos_pendentes(true)'
    );
  END IF;
END
$agenda$;

-- Reserva do vínculo: só UM processador cria o contato de um cliente.
-- Devolve '<ação>:<senha da reserva>' (ou só 'negado'/'ocupado'). Ações:
--   'criar'       primeira vez: este processador cria;
--   'atualizar'   já existe contato salvo nesta conta;
--   'reconciliar' uma tentativa anterior pode ter criado o contato sem salvar
--                 o vínculo (queda, erro de banco): procurar o contato pelo
--                 marcador do Brizu antes de criar outro (evita duplicar);
--   'ocupado'     outro processador renovou a reserva há menos de 60 s.
-- O processador RENOVA a reserva (brizu_renovar_reserva_contato) logo antes
-- de cada chamada ao Google que pode criar; cada chamada dura no máximo 8 s.
-- Assim uma reserva viva nunca é tomada por outro processador.
DROP FUNCTION IF EXISTS public.brizu_reservar_contato_google(uuid, uuid, uuid);
CREATE OR REPLACE FUNCTION public.brizu_reservar_contato_google(
  p_client uuid,
  p_shop uuid,
  p_professional uuid,
  p_conta text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v public.client_google_contacts%ROWTYPE;
  v_conta text := coalesce(lower(btrim(p_conta)), '');
BEGIN
  -- O cliente precisa ser da loja informada (nunca cruza lojas).
  IF NOT EXISTS (SELECT 1 FROM public.clients WHERE id = p_client AND shop_id = p_shop) THEN
    RETURN 'negado';
  END IF;
  INSERT INTO public.client_google_contacts (client_id, shop_id, professional_id, conta_google)
  VALUES (p_client, p_shop, p_professional, v_conta)
  ON CONFLICT (client_id) DO NOTHING
  RETURNING * INTO v;
  IF FOUND THEN
    RETURN 'criar:' || v.reserva::text;
  END IF;

  SELECT * INTO v FROM public.client_google_contacts WHERE client_id = p_client FOR UPDATE;
  -- O vínculo sumiu no meio (cliente apagado em cascata): nada a reservar.
  IF NOT FOUND THEN
    RETURN 'negado';
  END IF;
  IF v.professional_id IS DISTINCT FROM p_professional
     OR v.conta_google IS DISTINCT FROM v_conta THEN
    -- O dono trocou de profissional ou de conta Google: recomeça na conta
    -- nova, procurando antes o contato pelo marcador (pode já existir lá).
    UPDATE public.client_google_contacts
       SET professional_id = p_professional, shop_id = p_shop, conta_google = v_conta,
           resource_name = NULL, etag = NULL, reservado_em = clock_timestamp(),
           synced_at = NULL, reserva = gen_random_uuid()
     WHERE client_id = p_client
    RETURNING * INTO v;
    RETURN 'reconciliar:' || v.reserva::text;
  END IF;
  IF v.resource_name IS NOT NULL THEN
    RETURN 'atualizar:' || v.reserva::text;
  END IF;
  IF v.reservado_em < clock_timestamp() - interval '60 seconds' THEN
    UPDATE public.client_google_contacts
       SET reservado_em = clock_timestamp(), reserva = gen_random_uuid()
     WHERE client_id = p_client
    RETURNING * INTO v;
    RETURN 'reconciliar:' || v.reserva::text;
  END IF;
  RETURN 'ocupado';
END;
$$;

-- Renova a reserva SÓ se ainda é a mesma (mesma senha, sem contato salvo).
-- false = outro processador assumiu: quem chamou deve parar sem criar nada.
CREATE OR REPLACE FUNCTION public.brizu_renovar_reserva_contato(
  p_client uuid,
  p_reserva uuid
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $fn$
BEGIN
  UPDATE public.client_google_contacts
     SET reservado_em = clock_timestamp()
   WHERE client_id = p_client
     AND reserva = p_reserva
     AND resource_name IS NULL;
  RETURN FOUND;
END;
$fn$;

REVOKE ALL ON FUNCTION public.brizu_renovar_reserva_contato(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_renovar_reserva_contato(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_enfileirar_contatos_da_loja(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_enfileirar_contatos_da_loja(uuid, integer) TO service_role;
REVOKE ALL ON FUNCTION private.brizu_conta_google(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_reservar_contato_google(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_reservar_contato_google(uuid, uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_importar_contatos_pendentes(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_importar_contatos_pendentes(boolean) TO service_role;
REVOKE ALL ON FUNCTION private.brizu_profissional_contatos_google(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.brizu_enfileirar_contato_google(uuid, uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.brizu_gatilho_contato_google() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.brizu_token_google_reimportar() FROM PUBLIC, anon, authenticated;
