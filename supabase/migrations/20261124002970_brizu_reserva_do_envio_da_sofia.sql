-- R50, lote 2: reserva do envio por item da fila da Sofia (fim do envio duplo).
--
-- Até aqui, o mesmo item podia mandar a mesma resposta duas vezes ao cliente:
-- (a) a vez de 5 minutos vencia durante o envio ao WhatsApp e outro worker
--     pegava a linha e enviava de novo;
-- (b) o processo caía entre o envio e o registro em whatsapp_messages, e a nova
--     tentativa enviava de novo.
--
-- Agora o worker reserva o envio no item, logo antes do primeiro envio ao
-- WhatsApp (public.brizu_sofia_reservar_envio), com a vez desta tentativa e a
-- janela do envio em andamento (p_em_andamento_s, do servidor). A
-- reserva guarda quando (enviando_desde), de qual tentativa (envio_token) e o id
-- FIXO da mensagem (envio_mensagem_id, derivado do item no servidor). Depois do
-- envio, a mensagem é gravada com esse id. A resposta da reserva:
--   'reservado'    livre, ou já reservada por esta mesma tentativa (o áudio
--                  depois do texto): pode enviar;
--   'ja_enviado'   a mensagem desse id já está gravada como enviada nesta
--                  conversa e loja: não envia, o item está respondido;
--   'em_andamento' reservada por outra tentativa há menos de p_em_andamento_s
--                  segundos (o envio dela pode estar no ar). O valor vem de uma
--                  constante única do servidor (JANELA_DO_ENVIO_EM_ANDAMENTO_S,
--                  8 min), maior que a vez de 5 min mais o pior POST (todo POST
--                  começa com a vez viva: a reconferência antes dele a exige) e
--                  que o pior caso de uma resposta inteira: texto
--                  com novas tentativas, voz e áudio (um teste confere): não
--                  envia; a fila tenta depois;
--   'revisao'      reservada por outra tentativa há mais que a janela e sem
--                  registro: não se sabe se saiu. Não reenvia. A linha morre
--                  como SOFIA_ENVIO_A_REVISAR, o evento envio_a_revisar vai para
--                  integration_logs (conta na saúde da Sofia) e a conversa vai
--                  para a equipe com o aviso "confira com o cliente";
--   'sem_vez'      a vez desta tentativa não vale mais: outro worker responde.
-- Quando o envio comprovadamente não saiu (o provedor recusou), o worker solta a
-- reserva (public.brizu_sofia_liberar_envio) antes de devolver a falha à fila, e
-- a nova tentativa envia normalmente. Uma exceção depois da reserva não solta:
-- a nova tentativa cai em 'em_andamento' e depois em 'revisao'.
--
-- Qualquer caminho que mate uma linha reservada sem registro (idade, teto de
-- tentativas, loja desligada, equipe assumiu) passa a ser revisão também: o
-- gatilho BEFORE trg_sofia_envio_a_revisar troca o motivo e grava o evento.
--
-- Itens antigos: uma linha em 'processing' na hora desta migração pode estar
-- com um envio do código antigo no ar (sem reserva e sem id fixo). Ela recebe a
-- reserva sem dono (enviando_desde = locked_at): se o worker antigo terminar,
-- completa normalmente; se a vez vencer, a nova tentativa vai para revisão, sem
-- reenviar às cegas; se ele devolver a falha à fila (processing -> retry), a
-- reserva sem dono cai (trg_sofia_reserva_sem_dono_cai), porque o código antigo
-- só faz isso quando o envio não saiu. Linhas pending/retry não mudam.
--
-- Rollback: docs/deploy/rollback/20261124002970-desfaz-reserva-do-envio-da-sofia.sql

BEGIN;

-- colunas novas, nulas e sem padrão: só catálogo, sem reescrever a tabela
ALTER TABLE public.sofia_dispatch_outbox
  ADD COLUMN IF NOT EXISTS enviando_desde timestamptz,
  ADD COLUMN IF NOT EXISTS envio_token uuid,
  ADD COLUMN IF NOT EXISTS envio_mensagem_id uuid;

COMMENT ON COLUMN public.sofia_dispatch_outbox.enviando_desde IS
  'R50: reserva do envio ao WhatsApp (brizu_sofia_reservar_envio). Nula = nenhum envio em curso nem incerto.';
COMMENT ON COLUMN public.sofia_dispatch_outbox.envio_token IS
  'R50: a vez (lock_token) da tentativa que reservou o envio. Nula com enviando_desde = reserva sem dono (envio do código antigo em curso na migração 2970).';
COMMENT ON COLUMN public.sofia_dispatch_outbox.envio_mensagem_id IS
  'R50: o id fixo de whatsapp_messages da resposta deste item (idDaConfirmacao no servidor).';

-- Índice da contagem das revisões na saúde (evento raro): no deploy, o passo
-- 2.5 do roteiro já o cria com CONCURRENTLY
-- (docs/deploy/pre-voo-indices-20261124002970-concurrently.sql); aqui o IF NOT
-- EXISTS não constrói nada. Num banco sem o passo (CI, local), a construção
-- trava escrita em integration_logs só pelo tempo dela; numa tabela grande sem
-- o passo, a migração recusa (como a 20261124002960 com os dela).
DO $passo25$
BEGIN
  -- tamanho físico (exato, sem depender de ANALYZE) ou a estimativa
  IF (pg_relation_size('public.integration_logs') > 64 * 1024 * 1024
      OR (SELECT c.reltuples FROM pg_class c WHERE c.oid = 'public.integration_logs'::regclass) > 100000)
     AND to_regclass('public.integration_logs_sofia_a_revisar_idx') IS NULL THEN
    RAISE EXCEPTION 'R50: integration_logs é grande (mais de 64 MB ou de 100000 linhas) e falta o índice das revisões da Sofia: rode antes o passo 2.5 do roteiro (CREATE INDEX CONCURRENTLY)';
  END IF;
END $passo25$;
CREATE INDEX IF NOT EXISTS integration_logs_sofia_a_revisar_idx
  ON public.integration_logs (created_at)
  WHERE provider = 'sofia' AND event = 'envio_a_revisar';
-- Um índice INVÁLIDO (CONCURRENTLY que falhou no meio) faria o IF NOT EXISTS
-- pular calado e a saúde varreria a tabela de logs: falha fechada.
DO $valida$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i
                   JOIN pg_class c ON c.oid = i.indexrelid
                  WHERE c.relname = 'integration_logs_sofia_a_revisar_idx'
                    AND c.relnamespace = 'public'::regnamespace
                    AND i.indisvalid) THEN
    RAISE EXCEPTION 'R50: índice integration_logs_sofia_a_revisar_idx faltando ou inválido. DROP INDEX CONCURRENTLY dele e rode de novo o passo 2.5 do roteiro';
  END IF;
END $valida$;

-- A mensagem deste id já está gravada como enviada pela Sofia nesta conversa e
-- loja? (pela chave primária de whatsapp_messages)
CREATE OR REPLACE FUNCTION private.brizu_sofia_envio_registrado(
  p_conversation_id uuid, p_shop_id uuid, p_mensagem_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT p_mensagem_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.whatsapp_messages m
     WHERE m.id = p_mensagem_id
       AND m.conversation_id = p_conversation_id
       AND m.shop_id = p_shop_id
       AND m.direction = 'outbound'
       AND m.status = 'sent');
$fn$;
REVOKE ALL ON FUNCTION private.brizu_sofia_envio_registrado(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_sofia_reservar_envio(
  p_id uuid, p_lock_token uuid, p_mensagem_id uuid, p_em_andamento_s integer)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_conversa uuid;
  v_loja uuid;
  v_desde timestamptz;
  v_token uuid;
  v_mensagem uuid;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_lock_token IS NULL OR p_mensagem_id IS NULL THEN
    RAISE EXCEPTION 'item, vez e id da mensagem são obrigatórios' USING ERRCODE = '22023';
  END IF;
  -- a janela vem do servidor; fora destes limites é erro do chamador (curta
  -- demais mandaria um envio no ar para revisão; longa demais travaria a fila)
  IF p_em_andamento_s IS NULL OR p_em_andamento_s NOT BETWEEN 60 AND 3600 THEN
    RAISE EXCEPTION 'janela do envio em andamento fora de 60 a 3600 s: %', p_em_andamento_s
      USING ERRCODE = '22023';
  END IF;
  -- FOR UPDATE: duas chamadas sobre o mesmo item decidem uma de cada vez
  SELECT o.conversation_id, o.shop_id, o.enviando_desde, o.envio_token, o.envio_mensagem_id
    INTO v_conversa, v_loja, v_desde, v_token, v_mensagem
    FROM public.sofia_dispatch_outbox o
   WHERE o.id = p_id
     AND o.status = 'processing'
     AND o.lock_token = p_lock_token
     AND o.locked_at >= now() - interval '5 minutes'
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'sem_vez';
  END IF;
  -- o id fixo vem do item: outro id na mesma linha é erro do chamador
  IF v_mensagem IS NOT NULL AND v_mensagem <> p_mensagem_id THEN
    RAISE EXCEPTION 'o id da mensagem difere do já reservado neste item' USING ERRCODE = '22023';
  END IF;
  IF private.brizu_sofia_envio_registrado(v_conversa, v_loja, p_mensagem_id) THEN
    RETURN 'ja_enviado';
  END IF;
  IF v_desde IS NULL OR v_token = p_lock_token THEN
    UPDATE public.sofia_dispatch_outbox o
       SET enviando_desde = coalesce(o.enviando_desde, now()),
           envio_token = p_lock_token,
           envio_mensagem_id = p_mensagem_id,
           updated_at = now()
     WHERE o.id = p_id;
    RETURN 'reservado';
  END IF;
  -- reservada por outra tentativa (ou sem dono, pela migração)
  IF v_desde >= now() - make_interval(secs => p_em_andamento_s) THEN
    RETURN 'em_andamento';
  END IF;
  -- não se sabe se saiu: a linha morre para revisão (o gatilho BEFORE grava o
  -- evento; o AFTER leva a conversa à equipe)
  UPDATE public.sofia_dispatch_outbox o
     SET status = 'dead',
         next_attempt_at = NULL,
         last_error = 'SOFIA_ENVIO_A_REVISAR',
         envio_mensagem_id = coalesce(o.envio_mensagem_id, p_mensagem_id),
         lock_token = NULL,
         locked_at = NULL,
         updated_at = now()
   WHERE o.id = p_id;
  RETURN 'revisao';
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_sofia_reservar_envio(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_reservar_envio(uuid, uuid, uuid, integer) TO service_role;

-- O envio comprovadamente não saiu (o provedor recusou): solta a reserva desta
-- tentativa para a próxima enviar. Só com a vez desta tentativa (a linha não foi
-- pega por outra) e só a reserva dela; nunca solta uma mensagem já gravada.
CREATE OR REPLACE FUNCTION public.brizu_sofia_liberar_envio(p_id uuid, p_lock_token uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.sofia_dispatch_outbox o
     SET enviando_desde = NULL,
         envio_token = NULL,
         envio_mensagem_id = NULL,
         updated_at = now()
   WHERE o.id = p_id
     AND o.status = 'processing'
     AND o.lock_token = p_lock_token
     AND o.envio_token = p_lock_token
     AND NOT private.brizu_sofia_envio_registrado(o.conversation_id, o.shop_id, o.envio_mensagem_id);
  RETURN FOUND;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_sofia_liberar_envio(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_liberar_envio(uuid, uuid) TO service_role;

-- Toda linha reservada que morre sem a mensagem gravada vira revisão, qualquer
-- que seja o caminho (reserva vencida, idade, teto de tentativas, loja
-- desligada, equipe assumiu, confirmação sem texto): o motivo passa a
-- SOFIA_ENVIO_A_REVISAR e o evento vai para integration_logs. Só roda na linha
-- reservada (WHEN), rara.
CREATE OR REPLACE FUNCTION private.brizu_sofia_envio_a_revisar()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  IF private.brizu_sofia_envio_registrado(NEW.conversation_id, NEW.shop_id, NEW.envio_mensagem_id) THEN
    RETURN NEW;
  END IF;
  NEW.last_error := 'SOFIA_ENVIO_A_REVISAR';
  INSERT INTO public.integration_logs (shop_id, provider, event, status, error, payload)
  VALUES (NEW.shop_id, 'sofia', 'envio_a_revisar', 'warn', 'SOFIA_ENVIO_A_REVISAR',
          jsonb_build_object('item_id', NEW.id,
                             'conversation_id', NEW.conversation_id,
                             'reservado_em', NEW.enviando_desde,
                             'motivo_anterior', OLD.last_error));
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION private.brizu_sofia_envio_a_revisar()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_sofia_envio_a_revisar ON public.sofia_dispatch_outbox;
CREATE TRIGGER trg_sofia_envio_a_revisar
  BEFORE UPDATE OF status ON public.sofia_dispatch_outbox
  FOR EACH ROW
  WHEN (NEW.status = 'dead' AND OLD.status IS DISTINCT FROM 'dead'
        AND NEW.enviando_desde IS NOT NULL)
  EXECUTE FUNCTION private.brizu_sofia_envio_a_revisar();

-- A reserva sem dono (item antigo, ver o cabeçalho) cai quando o worker antigo
-- devolve a falha à fila (processing -> retry/pending): o código antigo só faz
-- isso quando o envio não saiu. A reserva de uma tentativa nova (com dono) não
-- cai aqui: ela só sai por brizu_sofia_liberar_envio.
CREATE OR REPLACE FUNCTION private.brizu_sofia_reserva_sem_dono_cai()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  NEW.enviando_desde := NULL;
  NEW.envio_mensagem_id := NULL;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION private.brizu_sofia_reserva_sem_dono_cai()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_sofia_reserva_sem_dono_cai ON public.sofia_dispatch_outbox;
CREATE TRIGGER trg_sofia_reserva_sem_dono_cai
  BEFORE UPDATE OF status ON public.sofia_dispatch_outbox
  FOR EACH ROW
  WHEN (OLD.status = 'processing' AND NEW.status IN ('retry', 'pending')
        AND NEW.enviando_desde IS NOT NULL AND NEW.envio_token IS NULL)
  EXECUTE FUNCTION private.brizu_sofia_reserva_sem_dono_cai();

-- A conversa vai para a equipe também na revisão, com o aviso dela (a
-- confirmação de uma ação feita pode ter saído: "confira", não "avise").
CREATE OR REPLACE FUNCTION private.brizu_sofia_confirmacao_nao_enviada()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  UPDATE public.whatsapp_conversations c
     SET human_requested = true,
         priority = CASE WHEN c.priority IN ('critico', 'alto') THEN c.priority ELSE 'alto' END,
         aviso_para_equipe = CASE WHEN NEW.last_error = 'SOFIA_ENVIO_A_REVISAR'
           THEN 'Resposta a conferir: a Sofia pode ter respondido ao cliente sem registrar a '
                || 'mensagem. Confira com o cliente se ele recebeu a resposta.'
           ELSE 'Confirmação não enviada: a Sofia fez a ação na agenda, mas a '
                || 'confirmação não chegou ao cliente. Avise o cliente.' END,
         aviso_para_equipe_em = clock_timestamp(),
         updated_at = now()
   WHERE c.id = NEW.conversation_id
     AND c.shop_id = NEW.shop_id;
  RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION private.brizu_sofia_confirmacao_nao_enviada()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_sofia_confirmacao_nao_enviada ON public.sofia_dispatch_outbox;
CREATE TRIGGER trg_sofia_confirmacao_nao_enviada
  AFTER UPDATE OF status ON public.sofia_dispatch_outbox
  FOR EACH ROW
  WHEN (NEW.status = 'dead' AND OLD.status IS DISTINCT FROM 'dead'
        AND (NEW.acao_feita_em IS NOT NULL OR NEW.last_error = 'SOFIA_ENVIO_A_REVISAR'))
  EXECUTE FUNCTION private.brizu_sofia_confirmacao_nao_enviada();

-- A saúde conta também as respostas a revisar das últimas 24 h (pelo índice
-- parcial integration_logs_sofia_a_revisar_idx, acima).
CREATE OR REPLACE FUNCTION public.brizu_saude_da_fila_da_sofia()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_agendada boolean := false;
  v_status text;
  v_fim timestamptz;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;

  -- dinâmico: o banco sem pg_cron não tem o schema cron
  IF to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE $q$
      SELECT count(*) = 1 FROM cron.job
       WHERE jobname = 'brizu-limpeza-sofia'
         AND active
         AND schedule = '30 3 * * *'
         AND command = 'SELECT private.brizu_limpar_sofia();'
    $q$ INTO v_agendada;
    IF to_regclass('cron.job_run_details') IS NOT NULL THEN
      EXECUTE $q$
        SELECT d.status, d.end_time
          FROM cron.job_run_details d
          JOIN cron.job j ON j.jobid = d.jobid
         WHERE j.jobname = 'brizu-limpeza-sofia'
           -- a última TERMINADA: a que está rodando agora não é falha nem sucesso
           AND d.end_time IS NOT NULL
         ORDER BY d.end_time DESC
         LIMIT 1
      $q$ INTO v_status, v_fim;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'limpeza_agendada', coalesce(v_agendada, false),
    'limpeza_ultimo_status', v_status,
    'limpeza_ultima_execucao', v_fim,
    'limpeza_agendada_em', (SELECT a.agendada_em FROM private.brizu_limpeza_sofia_agenda a),
    -- o '30 3 * * *' é no fuso do pg_cron (GMT no Supabase): a página mostra o real
    'limpeza_fuso', current_setting('cron.timezone', true),
    'itens', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                       'item', r.item, 'ligado', r.ligado, 'dias', r.dias) ORDER BY r.item), '[]'::jsonb)
                FROM private.brizu_retencao_sofia r),
    'expiradas_por_idade_24h', (SELECT count(*)
                                  FROM public.sofia_dispatch_outbox o
                                 WHERE o.last_error = 'SOFIA_EXPIRADA_POR_IDADE'
                                   AND o.updated_at >= now() - interval '24 hours'),
    -- mensagens da Sofia que SAÍRAM ao cliente e o banco recusou o registro em
    -- whatsapp_messages (registrarMensagemDaSofia): a equipe não as vê no
    -- Atendimento. Só o servidor grava esse evento; página só de super_admin.
    -- Usa o índice parcial integration_logs_sofia_sem_registro_idx, sem varrer
    -- a tabela de logs.
    'enviadas_sem_registro_24h', (SELECT count(*)
                                    FROM public.integration_logs l
                                   WHERE l.provider = 'sofia'
                                     AND l.event = 'mensagem_enviada_sem_registro'
                                     AND l.created_at >= now() - interval '24 hours'),
    -- respostas reservadas cujo envio ficou incerto (a tentativa caiu ou perdeu
    -- a vez depois de reservar, sem registro): não foram reenviadas, a conversa
    -- foi para a equipe conferir. Índice parcial integration_logs_sofia_a_revisar_idx.
    'envios_a_revisar_24h', (SELECT count(*)
                               FROM public.integration_logs l
                              WHERE l.provider = 'sofia'
                                AND l.event = 'envio_a_revisar'
                                AND l.created_at >= now() - interval '24 hours'),
    -- recebidas há mais de 17 min que ainda podem sair: com a rotina da fila
    -- rodando a cada minuto, o claim mata aos 15 as pendentes e as em
    -- processamento de lease vencido (5 min); 2 min de folga em cada prazo para
    -- não acusar a que acabou de passar. Estas mostram a fila parada.
    -- A confirmação de uma ação feita (acao_feita_em) não morre por idade e
    -- espera o backoff: parada só se a próxima tentativa venceu há mais de 2
    -- min sem claim, ou com a vez vencida há mais de 7 min.
    'paradas_na_fila', (SELECT count(*)
                          FROM public.sofia_dispatch_outbox o
                         WHERE (o.acao_feita_em IS NULL
                                AND o.created_at < now() - interval '17 minutes'
                                AND (o.status IN ('pending', 'retry')
                                     OR (o.status = 'processing'
                                         AND o.locked_at < now() - interval '7 minutes')))
                            OR (o.acao_feita_em IS NOT NULL
                                AND ((o.status IN ('pending', 'retry')
                                      AND coalesce(o.next_attempt_at, o.updated_at)
                                          < now() - interval '2 minutes')
                                     OR (o.status = 'processing'
                                         AND o.locked_at < now() - interval '7 minutes'))))
  );
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_saude_da_fila_da_sofia() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_saude_da_fila_da_sofia() TO service_role;

-- Itens antigos: envio do código antigo possivelmente no ar (ver o cabeçalho).
-- Usa o índice parcial sofia_dispatch_outbox_em_processamento_idx (2960).
UPDATE public.sofia_dispatch_outbox o
   SET enviando_desde = coalesce(o.locked_at, now()),
       envio_token = NULL,
       envio_mensagem_id = NULL
 WHERE o.status = 'processing'
   AND o.enviando_desde IS NULL;

COMMIT;
