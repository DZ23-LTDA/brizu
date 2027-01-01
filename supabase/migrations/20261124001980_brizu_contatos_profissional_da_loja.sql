-- Contatos do Google: o profissional tem de ser da loja, e a importação só é
-- marcada como feita quando de fato aconteceu (decisão do orquestrador,
-- 2026-12-03).
--
-- Antes:
--   * private.brizu_enfileirar_contato_google aceitava qualquer p_professional:
--     um chamador interno com o id errado gravaria um pedido mandando o cliente
--     de uma loja para o Google de um profissional de OUTRA loja;
--   * brizu_enfileirar_contatos_da_loja chamada para um profissional que não é
--     o dos Contatos da loja (um funcionário conectado) gravava
--     contatos_importados_em sem importar nada: o estado dizia "importado" e
--     era mentira (e, se ele passasse a ser o dos Contatos, a importação nunca
--     rodava).
--
-- Agora:
--   * a reserva do vínculo (brizu_reservar_contato_google) devolve 'negado'
--     para profissional que não seja da loja (ou inexistente), sem gravar, e um
--     vínculo antigo gravado com outra loja recomeça (reconciliar) na loja certa;
--   * a fila por cliente recusa profissional que não seja da loja do cliente
--     com o erro próprio 'brizu_contatos_profissional_de_outra_loja' (P0001),
--     sem gravar nada (o gatilho do cliente e as recuperações já chamam dentro
--     de um bloco de exceção: só avisam);
--   * a importação da loja não marca nada no ramo "não é o profissional dos
--     Contatos"; só marca quando importou (lote incompleto = acabou);
--   * a rotina agendada (brizu_importar_contatos_pendentes) só chama o
--     profissional VIGENTE dos Contatos de cada loja: quem não é não tem
--     importação a fazer e não ocupa o lote de 50.
-- Linhas antigas marcadas pelo ramo antigo ficam como estão (não dá para
-- distingui-las de uma importação real); reconectar zera a marca (gatilho
-- brizu_token_google_reimportar) e a importação roda.
-- Mesmas assinaturas (CREATE OR REPLACE mantém os GRANTs):
-- scripts/cutover/reconciliar-acl-funcoes.sql não muda.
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
  -- O profissional precisa ser DESTA loja: nunca grava pedido que mande o
  -- cliente para o Google de um profissional de outra loja (erro próprio,
  -- nada gravado; quem chama de dentro de um bloco de exceção só avisa).
  -- Sem profissional (nulo): nada a fazer, sem erro.
  IF p_professional IS NULL THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals WHERE id = p_professional AND shop_id = p_shop
  ) THEN
    RAISE EXCEPTION 'brizu_contatos_profissional_de_outra_loja' USING ERRCODE = 'P0001';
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
    -- Não é o profissional dos Contatos da loja: nada a importar, e NÃO marca a
    -- importação como feita (ela não aconteceu). Se ele passar a ser o
    -- profissional dos Contatos, a importação roda. A rotina agendada só
    -- chama o profissional vigente de cada loja, então não insiste neste.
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
       -- só o profissional VIGENTE dos Contatos da loja dele: quem não é (um
       -- funcionário conectado, o dono antigo) não tem importação a fazer e
       -- não ocupa o lote de 50 das lojas que têm
       AND EXISTS (
         SELECT 1 FROM public.professionals AS p
          WHERE p.id = t.professional_id
            AND private.brizu_profissional_contatos_google(p.shop_id) = t.professional_id
       )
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
  -- O profissional também tem de ser desta loja: o vínculo nunca guarda o
  -- profissional de outra loja (nem um id inexistente).
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals WHERE id = p_professional AND shop_id = p_shop
  ) THEN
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
  -- (vínculo antigo gravado com OUTRA loja também recomeça, na loja certa:
  -- nunca é reaproveitado como se fosse desta)
  IF v.professional_id IS DISTINCT FROM p_professional
     OR v.conta_google IS DISTINCT FROM v_conta
     OR v.shop_id IS DISTINCT FROM p_shop THEN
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

COMMIT;
