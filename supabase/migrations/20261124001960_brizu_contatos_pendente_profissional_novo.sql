-- O pedido de Contatos que fica na fila leva o profissional MAIS NOVO
-- (decisão do orquestrador, 2026-12-03).
--
-- Antes (20261124001910): quando já havia um pendente do cliente, o pedido novo
-- não entrava e o que ficava mantinha o professional_id de quando entrou. Se o
-- dono trocou de profissional ou de conta Google nesse meio-tempo, o consumidor
-- (que usa o professional_id do payload) sincronizava com o profissional antigo.
--
-- Agora o pendente que fica (mesmo id, event_id e created_at) recebe o
-- professional_id mais novo:
--   * na fila por cliente (private.brizu_enfileirar_contato_google): tanto
--     quando a conferência já vê o pendente quanto quando ele entra no meio
--     (ON CONFLICT ... DO UPDATE só do payload; o retorno continua false, o
--     evento de domínio do pedido que não entrou é apagado);
--   * na importação da loja (brizu_enfileirar_contatos_da_loja): o profissional
--     é relido DEPOIS da trava da loja (se mudou enquanto ela esperava, ela sai
--     sem gravar nada com o profissional antigo); os pendentes da loja passam
--     ao profissional atual, e o pendente que entrar no meio também (DO
--     UPDATE); o retorno conta só os pedidos novos.
--     A correção dos pendentes vale também quando a importação já foi
--     concluída (a conferência de "já importado" vem depois dela).
--   * a atualização dos pendentes pula linha travada por outra transação (SKIP
--     LOCKED): ela nunca espera por quem segura a linha. (A inserção com ON
--     CONFLICT ainda espera, só na corrida com um pendente sendo gravado agora.)
--   * nova tentativa do consumidor (PROCESSING -> PENDING) sem pendente mais
--     novo: o gatilho brizu_contato_google_tentativa_substituida grava o
--     profissional VIGENTE da loja no payload. O gatilho passa a SECURITY
--     DEFINER (o consumidor roda como service_role, que não executa as
--     funções do schema private); sem EXECUTE para PUBLIC, anon, authenticated.
-- Mesmas travas, mesmo índice único e mesmas assinaturas (CREATE OR REPLACE
-- mantém os GRANTs): scripts/cutover/reconciliar-acl-funcoes.sql não muda.
BEGIN;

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
  v_inserido boolean;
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
    -- O pedido que fica leva o profissional mais novo (o dono pode ter trocado
    -- de profissional ou de conta desde que ele entrou na fila).
    -- Linha travada por outra transação agora é pulada (SKIP LOCKED): salvar
    -- o cliente nunca espera por ela; quem a segura já grava o profissional.
    UPDATE public.outbox_events
       SET payload = jsonb_set(payload, '{professional_id}', to_jsonb(p_professional))
     WHERE id IN (
       SELECT o.id FROM public.outbox_events AS o
        WHERE o.channel = 'google_contacts'
          AND o.tenant_id = p_shop
          AND o.aggregate_id = p_client
          AND o.event_type = 'CLIENT_UPSERTED'
          AND o.status = 'PENDING'
          AND o.payload->>'professional_id' IS DISTINCT FROM p_professional::text
        FOR UPDATE SKIP LOCKED
     );
    RETURN false;
  END IF;

  INSERT INTO public.domain_events
    (tenant_id, aggregate_type, aggregate_id, event_type, source, payload)
  VALUES
    (p_shop, 'client', p_client, 'CLIENT_UPSERTED', 'db_trigger',
     jsonb_build_object('client_id', p_client))
  RETURNING id INTO v_evento;

  -- Já há pedido pendente deste cliente (inclusive um que outra transação
  -- acabou de confirmar: a inserção espera por ela): não duplica; o que fica
  -- recebe o profissional mais novo.
  INSERT INTO public.outbox_events
    (tenant_id, event_id, event_type, aggregate_id, channel, payload)
  VALUES
    (p_shop, v_evento, 'CLIENT_UPSERTED', p_client, 'google_contacts',
     jsonb_build_object('client_id', p_client, 'professional_id', p_professional))
  ON CONFLICT (tenant_id, aggregate_id, event_type)
    WHERE channel = 'google_contacts' AND status = 'PENDING'
  -- já havia pendente: ele fica (mesmo id, event_id e created_at), só com o
  -- profissional mais novo
  DO UPDATE SET payload = jsonb_set(public.outbox_events.payload, '{professional_id}',
                                    EXCLUDED.payload->'professional_id')
  RETURNING (xmax = 0) INTO v_inserido;
  IF NOT coalesce(v_inserido, false) THEN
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
  v_atual uuid;
BEGIN
  SELECT p.shop_id INTO v_shop FROM public.professionals AS p WHERE p.id = p_professional;
  IF v_shop IS NULL THEN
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
  -- Relido DEPOIS da trava da loja: se o profissional dos Contatos mudou
  -- enquanto esta importação esperava (o dono reconectou outra conta ou outro
  -- profissional), ela não grava nada com o profissional que não vale mais;
  -- a importação do profissional novo cuida dos clientes.
  -- (consulta completa, não expressão: pega uma fotografia nova do banco)
  SELECT private.brizu_profissional_contatos_google(v_shop) INTO v_atual;
  IF v_atual IS DISTINCT FROM v_prof THEN
    RETURN 0;
  END IF;
  v_conta := private.brizu_conta_google(v_prof);

  -- Os pedidos da loja que já estão na fila passam a levar o profissional
  -- atual (o dono pode ter trocado de profissional ou de conta). Linha
  -- travada por outra transação é pulada: quem a segura já grava o atual.
  UPDATE public.outbox_events
     SET payload = jsonb_set(payload, '{professional_id}', to_jsonb(v_prof))
   WHERE id IN (
     SELECT o.id FROM public.outbox_events AS o
      WHERE o.channel = 'google_contacts'
        AND o.tenant_id = v_shop
        AND o.event_type = 'CLIENT_UPSERTED'
        AND o.status = 'PENDING'
        AND o.payload->>'professional_id' IS DISTINCT FROM v_prof::text
      FOR UPDATE SKIP LOCKED
   );

  -- Importação já concluída: nada mais a fazer (os pendentes já foram
  -- corrigidos acima; chamada barata, pode repetir).
  IF EXISTS (
    SELECT 1 FROM public.professional_calendar_tokens
     WHERE professional_id = p_professional AND provider = 'google'
       AND contatos_importados_em IS NOT NULL
  ) THEN
    RETURN 0;
  END IF;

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
    -- pendente que entrou no meio: fica (mesmo id), com o profissional atual
    DO UPDATE SET payload = jsonb_set(public.outbox_events.payload, '{professional_id}',
                                      EXCLUDED.payload->'professional_id')
    RETURNING event_id, (xmax = 0) AS inserido
  )
  SELECT (SELECT count(*) FROM ev), (SELECT count(*) FROM ob WHERE inserido),
         (SELECT array_agg(ev.id) FROM ev
           WHERE ev.id NOT IN (SELECT event_id FROM ob WHERE inserido))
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

CREATE OR REPLACE FUNCTION private.brizu_contato_google_tentativa_substituida()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_atual uuid;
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
  ELSE
    -- Volta para a fila com o profissional VIGENTE da loja (o dono pode ter
    -- trocado de profissional ou de conta enquanto o pedido era processado).
    SELECT private.brizu_profissional_contatos_google(NEW.tenant_id) INTO v_atual;
    IF v_atual IS NOT NULL THEN
      NEW.payload := jsonb_set(NEW.payload, '{professional_id}', to_jsonb(v_atual));
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_contato_google_tentativa_substituida() FROM PUBLIC, anon, authenticated;

COMMIT;
