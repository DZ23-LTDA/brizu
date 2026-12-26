-- Rollback da 20261124002970 (R50, lote 2: reserva do envio por item da fila da
-- Sofia). Tira a reserva (funções, gatilhos e colunas) e volta o gatilho da
-- confirmação não enviada e a saúde da fila ao que a 20261124002960 deixou.
-- Ordem OBRIGATÓRIA: primeiro volte o app para uma versão que não chama
-- public.brizu_sofia_reservar_envio nem public.brizu_sofia_liberar_envio; só
-- então rode este SQL. Sem a reserva, volta o risco do envio duplo (a vez que
-- vence no meio do envio, ou a queda entre o envio e o registro).
-- O índice integration_logs_sofia_a_revisar_idx NÃO sai aqui: DROP INDEX
-- trava a tabela e o app está no ar durante o rollback. Ele não atrapalha o app
-- antigo; para tirá-lo sem travar, depois deste arquivo:
--   docs/deploy/rollback/20261124002970-desfaz-indices-concurrently.sql
-- Os eventos envio_a_revisar já gravados ficam em integration_logs.
BEGIN;

DROP TRIGGER IF EXISTS trg_sofia_envio_a_revisar ON public.sofia_dispatch_outbox;
DROP TRIGGER IF EXISTS trg_sofia_reserva_sem_dono_cai ON public.sofia_dispatch_outbox;
DROP FUNCTION IF EXISTS private.brizu_sofia_envio_a_revisar();
DROP FUNCTION IF EXISTS private.brizu_sofia_reserva_sem_dono_cai();
DROP FUNCTION IF EXISTS public.brizu_sofia_reservar_envio(uuid, uuid, uuid, integer);
DROP FUNCTION IF EXISTS public.brizu_sofia_liberar_envio(uuid, uuid);
DROP FUNCTION IF EXISTS private.brizu_sofia_envio_registrado(uuid, uuid, uuid);

-- o gatilho da confirmação não enviada como a 20261124002960 o deixou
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
         aviso_para_equipe = 'Confirmação não enviada: a Sofia fez a ação na agenda, mas a '
                             || 'confirmação não chegou ao cliente. Avise o cliente.',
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
        AND NEW.acao_feita_em IS NOT NULL)
  EXECUTE FUNCTION private.brizu_sofia_confirmacao_nao_enviada();

-- a saúde da fila como a 20261124002960 a deixou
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
    -- Usa o índice parcial integration_logs_sofia_sem_registro_idx (só estas
    -- linhas), sem varrer a tabela de logs.
    'enviadas_sem_registro_24h', (SELECT count(*)
                                    FROM public.integration_logs l
                                   WHERE l.provider = 'sofia'
                                     AND l.event = 'mensagem_enviada_sem_registro'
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

-- as colunas da reserva (só catálogo)
ALTER TABLE public.sofia_dispatch_outbox
  DROP COLUMN IF EXISTS enviando_desde,
  DROP COLUMN IF EXISTS envio_token,
  DROP COLUMN IF EXISTS envio_mensagem_id;

COMMIT;
