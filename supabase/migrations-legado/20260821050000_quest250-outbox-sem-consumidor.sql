-- quest250 — 570 eventos no outbox, nenhum consumidor
--
-- Medido no banco de ensaio:
--
--   outbox_events: 570 linhas, 570 PENDING, 0 processadas
--   canais: push 192, google_sync 192, realtime 186
--   cron.job: 21 jobs, NENHUM chama /api/cron/outbox-process
--
-- O endpoint existe (`src/routes/api/cron/outbox-process.ts`), está protegido
-- por `CRON_SECRET` com comparação em tempo constante e falha fechada. O que
-- nunca existiu foi o agendamento que o chama. O padrão outbox garante entrega
-- justamente por ter um consumidor rodando; sem ele, `emit_domain_event` só
-- enche uma tabela — e o produto promete push, sincronização com o Google
-- Calendar e broadcast de tempo real que nunca saem.
--
-- A cada minuto, e não a cada 5 minutos: a fila alimenta notificação de
-- agendamento. Um cliente que remarca e recebe o aviso 5 minutos depois já
-- ligou para a loja.
--
-- NOTA DE CUTOVER: `CORE_HOOK_BASE_URL` no vault ainda é `http://127.0.0.1:1`,
-- endereço reservado para "não conecta". Enquanto estiver assim ESTE job também
-- não entrega — como os outros 8 que dependem dele. A quest249 tornou isso
-- visível (`saude_dos_hooks_de_cron`); repontar a URL é passo de cutover.

DO $$
BEGIN
  PERFORM cron.unschedule('outbox-process');
EXCEPTION WHEN OTHERS THEN
  NULL; -- não existia; seguir
END $$;

SELECT cron.schedule(
  'outbox-process',
  '* * * * *',
  $cron$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'CORE_HOOK_BASE_URL' LIMIT 1)
           || '/api/cron/outbox-process',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      -- O endpoint lê `Authorization: Bearer <CRON_SECRET>`, não `x-cron-secret`.
      -- Copiar o header dos outros jobs deixaria este em 401 para sempre.
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET' LIMIT 1)
    ),
    body := '{}'::jsonb);
  $cron$
);

COMMENT ON EXTENSION pg_cron IS
  'Agendador. O job outbox-process (quest250) e o unico consumidor da fila de '
  'outbox: sem ele emit_domain_event so enche tabela.';
