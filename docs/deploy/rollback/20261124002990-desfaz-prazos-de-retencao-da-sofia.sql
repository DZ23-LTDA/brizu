-- Rollback da 20261124002990 (R50, lote 4: os 14 prazos de retenção da Sofia
-- ligados). Volta private.brizu_retencao_sofia ao que a 20261124002960 deixou:
-- só fila_payload (7 dias) e confirmacoes (30 dias) ligados, os outros 12
-- desligados com os prazos de antes (audit_log 90, action_recommendations 365).
-- Também desfaz o registro do resultado da última execução: a saúde volta à
-- versão da 20261124002970 (sem ultimas_linhas; o app novo trata a falta como
-- "sem execução"), a limpeza volta a ser só o corpo da 20261124002960 e a
-- tabela private.brizu_limpeza_sofia_resultado sai.
-- O que a limpeza já apagou NÃO volta (só de backup). A Política de
-- Privacidade nova (seção 6) passa a prometer prazos que o banco não cumpre:
-- volte o app para a versão anterior junto, ou reaplique a migração.
BEGIN;

UPDATE private.brizu_retencao_sofia r
   SET ligado = p.ligado,
       dias = p.dias,
       atualizado_em = now()
  FROM (VALUES
    ('fila_payload', true, 7),
    ('confirmacoes', true, 30),
    ('action_recommendations', false, 365),
    ('audit_log', false, 90),
    ('customer_profiles', false, 365),
    ('manager_snapshots', false, 365),
    ('opportunities', false, 180),
    ('quality_events', false, 90),
    ('relationship_health', false, 365),
    ('relationship_hint_events', false, 180),
    ('return_drift_snapshots', false, 365),
    ('return_predictions', false, 365),
    ('threads_equipe', false, 365),
    ('sofia_actions', false, 365)
  ) AS p(item, ligado, dias)
 WHERE r.item = p.item;

COMMENT ON TABLE private.brizu_retencao_sofia IS
  'R50: prazos da limpeza diária da Sofia (private.brizu_limpar_sofia). ligado = false fica de fora. Ligar um item exige decisão da dona e uma migração.';

-- a limpeza volta a ser a da 2960 (sem gravar o resultado); a saúde, a da 2970
DO $volta$
BEGIN
  IF to_regprocedure('private.brizu_limpar_sofia_itens()') IS NOT NULL THEN
    DROP FUNCTION IF EXISTS private.brizu_limpar_sofia();
    ALTER FUNCTION private.brizu_limpar_sofia_itens() RENAME TO brizu_limpar_sofia;
  END IF;
END $volta$;
REVOKE ALL ON FUNCTION private.brizu_limpar_sofia() FROM PUBLIC, anon, authenticated, service_role;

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

DROP TABLE IF EXISTS private.brizu_limpeza_sofia_resultado;

DO $prazos$
BEGIN
  IF (SELECT array_agg(item || ':' || dias ORDER BY item) FROM private.brizu_retencao_sofia WHERE ligado)
     IS DISTINCT FROM ARRAY['confirmacoes:30', 'fila_payload:7']
     OR (SELECT count(*) FROM private.brizu_retencao_sofia) <> 14 THEN
    RAISE EXCEPTION 'rollback da 2990: prazos não voltaram ao estado da 2960';
  END IF;
END $prazos$;

COMMIT;
