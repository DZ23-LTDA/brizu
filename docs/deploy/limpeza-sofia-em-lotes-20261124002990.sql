-- Limpeza manual em lotes da Sofia (R50 lote 4, migração 20261124002990).
--
-- Quando rodar: só se o passo 29 do pré-voo (docs/deploy/pre-voo-migracoes.sql)
-- mostrar acima_de_100_mil = true em algum item ou no total (o passo 29b
-- reprova). Rode ANTES do push da 2990 (roteiro 1.22; a 2990 só sobe com o
-- 29b aprovado): a rotina brizu-limpeza-sofia roda os 14 itens numa transação só,
-- cada um num DELETE só, e 100 mil linhas ou mais numa transação seguram
-- travas e incham o WAL.
--
-- Como rodar (fora de transação: cada lote é um comando, e o psql em
-- autocommit grava um por vez; interromper no meio é seguro, o que já saiu
-- fica apagado e o resto sai na próxima vez ou na rotina):
--   psql -X -v ON_ERROR_STOP=1 -f docs/deploy/limpeza-sofia-em-lotes-20261124002990.sql
--
-- Apaga exatamente o que a limpeza diária apagaria com os prazos da 2990, com
-- os mesmos critérios de private.brizu_limpar_sofia() e das cleanup_sofia_*:
-- tests/sql/retencao-da-sofia-ligada.sql roda este arquivo num banco
-- descartável e confere que, depois dele, a limpeza não acha mais nada e que
-- nada dentro do prazo saiu. Cobre os 14 itens: fila_payload zera o payload
-- (a linha fica, por idempotência), e as conversas da equipe saem com as
-- mensagens em lotes atômicos medidos em linhas (no fim), para o CASCADE não
-- arrastar um volume sem limite num comando só.
-- Depois: rode o passo 29 de novo; tudo tem de estar abaixo de 100 mil (o que
-- sobrar, a rotina apaga às 03:30).
\set ON_ERROR_STOP on
\set AUTOCOMMIT on

-- Cada SELECT abaixo gera um comando por lote de 5000 linhas e o \gexec roda
-- um por um. Um lote a mais que o necessário só não apaga nada.
SELECT format($d$UPDATE public.sofia_dispatch_outbox SET payload = '{}'::jsonb WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM public.sofia_dispatch_outbox
   WHERE status IN ('succeeded', 'dead') AND payload <> '{}'::jsonb
     AND created_at < now() - interval '7 days' LIMIT 5000))$d$)
  FROM generate_series(1, (SELECT ceil(count(*) / 5000.0)::int FROM public.sofia_dispatch_outbox
                            WHERE status IN ('succeeded', 'dead') AND payload <> '{}'::jsonb
                              AND created_at < now() - interval '7 days'))
\gexec

SELECT format($d$DELETE FROM private.sofia_confirmacoes_envio WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM private.sofia_confirmacoes_envio
   WHERE coalesce(consumido_em, vence_em) < now() - interval '30 days' LIMIT 5000))$d$)
  FROM generate_series(1, (SELECT ceil(count(*) / 5000.0)::int FROM private.sofia_confirmacoes_envio
                            WHERE coalesce(consumido_em, vence_em) < now() - interval '30 days'))
\gexec

SELECT format($d$DELETE FROM private.sofia_confirmacoes_acao WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM private.sofia_confirmacoes_acao
   WHERE coalesce(consumido_em, vence_em) < now() - interval '30 days' LIMIT 5000))$d$)
  FROM generate_series(1, (SELECT ceil(count(*) / 5000.0)::int FROM private.sofia_confirmacoes_acao
                            WHERE coalesce(consumido_em, vence_em) < now() - interval '30 days'))
\gexec

SELECT format($d$DELETE FROM public.sofia_quality_events WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM public.sofia_quality_events
   WHERE created_at < now() - interval '90 days' LIMIT 5000))$d$)
  FROM generate_series(1, (SELECT ceil(count(*) / 5000.0)::int FROM public.sofia_quality_events
                            WHERE created_at < now() - interval '90 days'))
\gexec

SELECT format($d$DELETE FROM public.sofia_audit_log WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM public.sofia_audit_log
   WHERE created_at < now() - interval '180 days' LIMIT 5000))$d$)
  FROM generate_series(1, (SELECT ceil(count(*) / 5000.0)::int FROM public.sofia_audit_log
                            WHERE created_at < now() - interval '180 days'))
\gexec

SELECT format($d$DELETE FROM public.sofia_action_recommendations WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM public.sofia_action_recommendations
   WHERE created_at < now() - interval '180 days' LIMIT 5000))$d$)
  FROM generate_series(1, (SELECT ceil(count(*) / 5000.0)::int FROM public.sofia_action_recommendations
                            WHERE created_at < now() - interval '180 days'))
\gexec

SELECT format($d$DELETE FROM public.sofia_opportunities WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM public.sofia_opportunities
   WHERE status <> 'converted' AND created_at < now() - interval '180 days' LIMIT 5000))$d$)
  FROM generate_series(1, (SELECT ceil(count(*) / 5000.0)::int FROM public.sofia_opportunities
                            WHERE status <> 'converted' AND created_at < now() - interval '180 days'))
\gexec

SELECT format($d$DELETE FROM public.sofia_relationship_hint_events WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM public.sofia_relationship_hint_events
   WHERE created_at < now() - interval '180 days' LIMIT 5000))$d$)
  FROM generate_series(1, (SELECT ceil(count(*) / 5000.0)::int FROM public.sofia_relationship_hint_events
                            WHERE created_at < now() - interval '180 days'))
\gexec

SELECT format($d$DELETE FROM public.sofia_customer_profiles WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM public.sofia_customer_profiles
   WHERE updated_at < now() - interval '365 days' LIMIT 5000))$d$)
  FROM generate_series(1, (SELECT ceil(count(*) / 5000.0)::int FROM public.sofia_customer_profiles
                            WHERE updated_at < now() - interval '365 days'))
\gexec

SELECT format($d$DELETE FROM public.sofia_manager_snapshots WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM public.sofia_manager_snapshots
   WHERE created_at < now() - interval '365 days' LIMIT 5000))$d$)
  FROM generate_series(1, (SELECT ceil(count(*) / 5000.0)::int FROM public.sofia_manager_snapshots
                            WHERE created_at < now() - interval '365 days'))
\gexec

SELECT format($d$DELETE FROM public.sofia_relationship_health WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM public.sofia_relationship_health
   WHERE updated_at < now() - interval '365 days' LIMIT 5000))$d$)
  FROM generate_series(1, (SELECT ceil(count(*) / 5000.0)::int FROM public.sofia_relationship_health
                            WHERE updated_at < now() - interval '365 days'))
\gexec

SELECT format($d$DELETE FROM public.sofia_return_drift_snapshots WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM public.sofia_return_drift_snapshots
   WHERE computed_at < now() - interval '365 days' LIMIT 5000))$d$)
  FROM generate_series(1, (SELECT ceil(count(*) / 5000.0)::int FROM public.sofia_return_drift_snapshots
                            WHERE computed_at < now() - interval '365 days'))
\gexec

SELECT format($d$DELETE FROM public.sofia_return_predictions WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM public.sofia_return_predictions
   WHERE created_at < now() - interval '365 days' LIMIT 5000))$d$)
  FROM generate_series(1, (SELECT ceil(count(*) / 5000.0)::int FROM public.sofia_return_predictions
                            WHERE created_at < now() - interval '365 days'))
\gexec

SELECT format($d$DELETE FROM public.sofia_actions WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM public.sofia_actions
   WHERE status IN ('succeeded', 'failed', 'canceled')
     AND coalesce(executed_at, updated_at) < now() - interval '365 days' LIMIT 5000))$d$)
  FROM generate_series(1, (SELECT ceil(count(*) / 5000.0)::int FROM public.sofia_actions
                            WHERE status IN ('succeeded', 'failed', 'canceled')
                              AND coalesce(executed_at, updated_at) < now() - interval '365 days'))
\gexec

-- As conversas da equipe saem com as mensagens delas, lote a lote, cada lote
-- num bloco só (uma transação): escolhe conversas até somar 5000 linhas
-- (conversa + mensagens; no máximo 500 conversas, e ao menos uma), trava essas
-- conversas (FOR UPDATE: quem está gravando mensagem nelas termina antes, e
-- quem chegar depois espera), reconfere a regra depois da trava (cada comando
-- do bloco enxerga o que já foi gravado) e só então apaga as mensagens e as
-- conversas. Assim nenhuma mensagem sai de conversa que fica. Uma conversa com
-- mais de 5000 mensagens vira um lote sozinha. O número de lotes é um teto
-- (cada dois lotes seguidos tiram 5000 linhas ou 500 conversas); o que sobra
-- não acha nada.
SELECT $d$DO $l$
DECLARE
  v uuid[];
BEGIN
  SELECT array_agg(s.id) INTO v
    FROM (SELECT t.id,
                 row_number() OVER (ORDER BY t.id) AS ordem,
                 sum(1 + c.n) OVER (ORDER BY t.id) AS acumulado
            FROM public.sofia_threads t
            CROSS JOIN LATERAL (SELECT count(*) AS n FROM public.sofia_messages m
                                 WHERE m.thread_id = t.id) c
           WHERE t.created_at < now() - interval '365 days'
             AND NOT EXISTS (SELECT 1 FROM public.sofia_messages m
                              WHERE m.thread_id = t.id
                                AND m.created_at >= now() - interval '365 days')
           ORDER BY t.id
           LIMIT 500) s
   WHERE s.ordem = 1 OR s.acumulado <= 5000;
  IF v IS NULL THEN
    RETURN;
  END IF;
  PERFORM 1 FROM public.sofia_threads t WHERE t.id = ANY (v) ORDER BY t.id FOR UPDATE;
  SELECT array_agg(t.id) INTO v
    FROM public.sofia_threads t
   WHERE t.id = ANY (v)
     AND t.created_at < now() - interval '365 days'
     AND NOT EXISTS (SELECT 1 FROM public.sofia_messages m
                      WHERE m.thread_id = t.id
                        AND m.created_at >= now() - interval '365 days');
  IF v IS NULL THEN
    RETURN;
  END IF;
  DELETE FROM public.sofia_messages m WHERE m.thread_id = ANY (v);
  DELETE FROM public.sofia_threads t WHERE t.id = ANY (v);
END
$l$$d$
  FROM generate_series(1, (SELECT 2 * (ceil(sum(1 + c.n) / 5000.0) + ceil(count(*) / 500.0))::int
                             FROM public.sofia_threads t
                             CROSS JOIN LATERAL (SELECT count(*) AS n FROM public.sofia_messages m
                                                  WHERE m.thread_id = t.id) c
                            WHERE t.created_at < now() - interval '365 days'
                              AND NOT EXISTS (SELECT 1 FROM public.sofia_messages m
                                               WHERE m.thread_id = t.id
                                                 AND m.created_at >= now() - interval '365 days')))
\gexec
