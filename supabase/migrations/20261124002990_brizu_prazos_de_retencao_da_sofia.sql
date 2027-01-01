-- R50, lote 4: os 14 prazos de retenção da Sofia ligados.
--
-- A 20261124002960 criou private.brizu_retencao_sofia (um item por linha) e a
-- limpeza diária private.brizu_limpar_sofia(), que percorre só os itens
-- ligados. Até aqui, só fila_payload (7 dias) e confirmacoes (30 dias) estavam
-- ligados: os outros 12 esperavam o prazo da dona.
--
-- Decisão da dona (delegada em 21/12/2026), registrada em
-- DZ23-Memoria/10-decisoes/2026-12-21-brizu-prazos-de-retencao-da-sofia.md:
-- TODOS ligados, com estes prazos (em dias):
--   fila_payload 7, confirmacoes 30, quality_events 90;
--   audit_log 180 (era 90), action_recommendations 180 (era 365),
--   opportunities 180, relationship_hint_events 180;
--   customer_profiles 365 (fixo na função), manager_snapshots 365,
--   relationship_health 365, return_drift_snapshots 365,
--   return_predictions 365, threads_equipe 365 (sem mensagem nova) e
--   sofia_actions 365 (depois de terminada).
-- A Política de Privacidade (src/routes/politica.tsx, seção 6) mostra os
-- mesmos prazos; um teste confere que a página e esta tabela não divergem.
--
-- A próxima execução da rotina brizu-limpeza-sofia (03:30 no fuso do pg_cron)
-- já apaga o que passou do prazo. A limpeza passa a gravar, por item, quantas
-- linhas tratou (private.brizu_limpeza_sofia_resultado), e a saúde
-- (public.brizu_saude_da_fila_da_sofia) mostra isso; o corpo da limpeza não
-- muda (vira private.brizu_limpar_sofia_itens, chamado pela de sempre). Antes do push, o passo 29 do pré-voo conta, item a item, o que essa
-- primeira execução vai apagar (a rotina roda os 14 itens numa transação, e
-- as cleanup_sofia_* apagam num DELETE só): se algum item ou o total passar
-- de 100 mil linhas, o roteiro (1.22) manda rodar
-- docs/deploy/limpeza-sofia-em-lotes-20261124002990.sql antes.
-- Rollback: docs/deploy/rollback/20261124002990-desfaz-prazos-de-retencao-da-sofia.sql
BEGIN;

UPDATE private.brizu_retencao_sofia r
   SET ligado = true,
       dias = p.dias,
       atualizado_em = now()
  FROM (VALUES
    ('fila_payload', 7),
    ('confirmacoes', 30),
    ('quality_events', 90),
    ('audit_log', 180),
    ('action_recommendations', 180),
    ('opportunities', 180),
    ('relationship_hint_events', 180),
    ('customer_profiles', 365),
    ('manager_snapshots', 365),
    ('relationship_health', 365),
    ('return_drift_snapshots', 365),
    ('return_predictions', 365),
    ('threads_equipe', 365),
    ('sofia_actions', 365)
  ) AS p(item, dias)
 WHERE r.item = p.item
   AND (r.ligado IS DISTINCT FROM true OR r.dias IS DISTINCT FROM p.dias);

COMMENT ON TABLE private.brizu_retencao_sofia IS
  'R50: prazos da limpeza diária da Sofia (private.brizu_limpar_sofia). Os 14 itens ligados desde a 20261124002990 (decisão da dona de 21/12/2026); a seção 6 da Política de Privacidade mostra os mesmos prazos. Mudar um prazo exige decisão da dona, uma migração e a página no mesmo lote.';

-- a tabela tem de terminar exatamente como decidido: 14 itens, todos ligados,
-- cada um no seu prazo (uma linha faltando ou a mais também barra)
DO $prazos$
DECLARE
  v_esperado text[] := ARRAY[
    'action_recommendations:180', 'audit_log:180', 'confirmacoes:30',
    'customer_profiles:365', 'fila_payload:7', 'manager_snapshots:365',
    'opportunities:180', 'quality_events:90', 'relationship_health:365',
    'relationship_hint_events:180', 'return_drift_snapshots:365',
    'return_predictions:365', 'sofia_actions:365', 'threads_equipe:365'];
  v_atual text[];
BEGIN
  SELECT array_agg(item || ':' || dias ORDER BY item) INTO v_atual
    FROM private.brizu_retencao_sofia WHERE ligado;
  IF v_atual IS DISTINCT FROM v_esperado
     OR (SELECT count(*) FROM private.brizu_retencao_sofia) <> 14 THEN
    RAISE EXCEPTION 'R50 lote 4: prazos de retenção da Sofia diferentes do decidido: %', v_atual;
  END IF;
END $prazos$;

-- ---------------------------------------------------------------------------
-- O resultado da última execução, por item, para a página de saúde
-- ---------------------------------------------------------------------------
-- Uma linha por item, sobrescrita a cada execução bem-sucedida (a execução que
-- falha desfaz tudo, inclusive esta gravação: o que fica é sempre o da última
-- que terminou). Item desligado sai da tabela.
CREATE TABLE IF NOT EXISTS private.brizu_limpeza_sofia_resultado (
  item text PRIMARY KEY REFERENCES private.brizu_retencao_sofia (item) ON DELETE CASCADE,
  linhas bigint NOT NULL CHECK (linhas >= 0),
  em timestamptz NOT NULL
);
REVOKE ALL ON TABLE private.brizu_limpeza_sofia_resultado FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_limpeza_sofia_resultado IS
  'R50 lote 4: quantas linhas cada item da limpeza diária da Sofia tratou na última execução bem-sucedida (private.brizu_limpar_sofia), na unidade do item: fila_payload = payloads zerados, threads_equipe = conversas (as mensagens delas saem em cascata e não entram na conta; o passo 29 do pré-voo as soma para medir o tamanho da transação). Lida pela saúde (brizu_saude_da_fila_da_sofia).';

-- A limpeza de sempre passa a se chamar brizu_limpar_sofia_itens: o corpo é
-- o da 20261124002960, copiado sem mudança (criado aqui, e não por ALTER
-- FUNCTION ... RENAME, para a definição vigente estar num CREATE que a
-- paridade de funções do test-db-local lê). brizu_limpar_sofia, o nome que a
-- rotina e as provas chamam, roda ela e grava o resultado.
CREATE OR REPLACE FUNCTION private.brizu_limpar_sofia_itens()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_res jsonb := '{}'::jsonb;
  v_item record;
  v_corte timestamptz;
  v_n integer;
  v_m integer;
  v_lote integer;
  v_inicio timestamptz;
BEGIN
  -- sempre, ligado ou não o item fila_payload: com a fila parada (nenhum
  -- claim rodando), a resposta velha morre por idade pelo menos aqui; em
  -- passagens de até 5000, até esvaziar ou até 2 min
  v_inicio := clock_timestamp();
  LOOP
    EXIT WHEN private.brizu_expirar_fila_da_sofia_por_idade() = 0
      OR clock_timestamp() - v_inicio > interval '2 minutes';
  END LOOP;
  FOR v_item IN
    SELECT item, dias FROM private.brizu_retencao_sofia WHERE ligado ORDER BY item
  LOOP
    v_corte := now() - make_interval(days => v_item.dias);
    v_n := 0;
    CASE v_item.item
      WHEN 'fila_payload' THEN
        -- pela data de RECEBIMENTO: nada sai depois de 15 min, então entregue
        -- ou morta há mais de 7 dias da chegada. Em lotes de 50000, mais
        -- antigas primeiro, até esvaziar ou até 2 min de orçamento por
        -- execução (mais de 1 milhão por dia; só um acúmulo acima disso fica
        -- para o dia seguinte). As linhas tocadas são só as já encerradas.
        v_inicio := clock_timestamp();
        LOOP
          -- linha travada por outra transação fica para a próxima passagem;
          -- ANY (ARRAY(...)): a seleção roda uma vez e a atualização vai pela pkey
          UPDATE public.sofia_dispatch_outbox o
             SET payload = '{}'::jsonb
           WHERE o.id = ANY (ARRAY(
             SELECT x.id FROM public.sofia_dispatch_outbox x
              WHERE x.status IN ('succeeded', 'dead')
                AND x.payload <> '{}'::jsonb
                AND x.created_at < v_corte
              ORDER BY x.created_at
              LIMIT 50000
              FOR UPDATE SKIP LOCKED));
          GET DIAGNOSTICS v_lote = ROW_COUNT;
          v_n := v_n + v_lote;
          EXIT WHEN v_lote < 50000 OR clock_timestamp() - v_inicio > interval '2 minutes';
        END LOOP;
      WHEN 'confirmacoes' THEN
        DELETE FROM private.sofia_confirmacoes_envio
         WHERE coalesce(consumido_em, vence_em) < v_corte;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        DELETE FROM private.sofia_confirmacoes_acao
         WHERE coalesce(consumido_em, vence_em) < v_corte;
        GET DIAGNOSTICS v_m = ROW_COUNT;
        v_n := v_n + v_m;
      WHEN 'action_recommendations' THEN
        v_n := public.cleanup_sofia_action_recommendations(v_item.dias);
      WHEN 'audit_log' THEN
        v_n := public.cleanup_sofia_audit_log(v_item.dias);
      WHEN 'customer_profiles' THEN
        v_n := public.cleanup_sofia_customer_profiles();
      WHEN 'manager_snapshots' THEN
        v_n := public.cleanup_sofia_manager_snapshots(v_item.dias);
      WHEN 'opportunities' THEN
        v_n := public.cleanup_sofia_opportunities(v_item.dias);
      WHEN 'quality_events' THEN
        v_n := public.cleanup_sofia_quality_events(v_item.dias);
      WHEN 'relationship_health' THEN
        v_n := public.cleanup_sofia_relationship_health(v_item.dias);
      WHEN 'relationship_hint_events' THEN
        v_n := public.cleanup_sofia_relationship_hint_events(v_item.dias);
      WHEN 'return_drift_snapshots' THEN
        v_n := public.cleanup_sofia_return_drift_snapshots(v_item.dias);
      WHEN 'return_predictions' THEN
        v_n := public.cleanup_sofia_return_predictions(v_item.dias);
      WHEN 'threads_equipe' THEN
        -- sem mensagem nova no prazo (updated_at da conversa não acompanha as
        -- mensagens); mensagens e confirmações saem junto (CASCADE)
        DELETE FROM public.sofia_threads t
         WHERE t.created_at < v_corte
           AND NOT EXISTS (
             SELECT 1 FROM public.sofia_messages m
              WHERE m.thread_id = t.id AND m.created_at >= v_corte);
        GET DIAGNOSTICS v_n = ROW_COUNT;
      WHEN 'sofia_actions' THEN
        -- só as terminadas; as pendentes e em execução ficam
        DELETE FROM public.sofia_actions a
         WHERE a.status IN ('succeeded', 'failed', 'canceled')
           AND coalesce(a.executed_at, a.updated_at) < v_corte;
        GET DIAGNOSTICS v_n = ROW_COUNT;
    END CASE;
    v_res := v_res || jsonb_build_object(v_item.item, coalesce(v_n, 0));
  END LOOP;
  RETURN v_res;
END;
$fn$;
REVOKE ALL ON FUNCTION private.brizu_limpar_sofia_itens() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.brizu_limpar_sofia()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_res jsonb := private.brizu_limpar_sofia_itens();
BEGIN
  INSERT INTO private.brizu_limpeza_sofia_resultado (item, linhas, em)
  SELECT e.key, e.value::bigint, now()
    FROM jsonb_each_text(v_res) e
  ON CONFLICT (item) DO UPDATE SET linhas = EXCLUDED.linhas, em = EXCLUDED.em;
  DELETE FROM private.brizu_limpeza_sofia_resultado x
   WHERE NOT (v_res ? x.item);
  RETURN v_res;
END;
$fn$;
REVOKE ALL ON FUNCTION private.brizu_limpar_sofia() FROM PUBLIC, anon, authenticated, service_role;

-- A saúde traz, por item, o resultado da última execução (o resto igual ao
-- da 20261124002970).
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
    -- cada item com o resultado da última execução bem-sucedida da limpeza
    -- (private.brizu_limpeza_sofia_resultado, 20261124002990): null = o item
    -- ainda não rodou ligado
    'itens', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                       'item', r.item, 'ligado', r.ligado, 'dias', r.dias,
                       'ultimas_linhas', x.linhas, 'ultima_execucao_em', x.em) ORDER BY r.item), '[]'::jsonb)
                FROM private.brizu_retencao_sofia r
                LEFT JOIN private.brizu_limpeza_sofia_resultado x ON x.item = r.item),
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

COMMIT;
