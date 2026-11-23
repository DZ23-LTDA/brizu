-- Migration 242: jobs de cron duplicados apontando para o mesmo endpoint.
--
-- Levantamento na producao (26 jobs, todos ativos):
--
--   /api/public/hooks/barber-reminders   TRES jobs
--     barber-reminders-hourly        0 * * * *
--     barber-reminders-job          */15 * * * *
--     dz23-barber-reminders-15min   */15 * * * *
--
--   /api/public/hooks/review-requests    DOIS jobs
--     review-requests-job            0 * * * *
--     sofia-review-requests         */15 * * * *
--
--   /api/public/hooks/sofia-auto-insights  DOIS (03:00 e 08:00)
--   /api/public/hooks/sofia-content        DOIS (04:00 e 09:00)
--
-- Os dois primeiros endpoints SAO idempotentes por flag
-- (reminder_24h_sent_at, reminder_2h_sent_at, review_request_sent_at): a
-- consulta filtra `.is(campo, null)` e marca depois de enviar. So que a marca
-- vem DEPOIS do envio, e no minuto :00 os tres jobs de lembrete disparam
-- juntos. Os tres leem a mesma lista com o campo ainda nulo, os tres enviam, e
-- so entao os tres marcam. Resultado: o cliente recebe a mesma mensagem de
-- WhatsApp ate tres vezes. A idempotencia protege contra REPETICAO NO TEMPO,
-- nao contra CONCORRENCIA.
--
-- Os dois de Sofia rodam em horarios diferentes, entao nao ha corrida — mas
-- fazem o mesmo trabalho duas vezes por dia, com custo de IA em dobro.
--
-- Criterio para escolher qual fica:
--   lembretes  -> a cada 15 min, porque existe janela de 2h antes do horario;
--                 de hora em hora essa janela escaparia. Fica UM dos */15.
--   avaliacoes -> a cada 15 min, mesmo motivo (2h apos a conclusao).
--   Sofia      -> o horario comercial, nao a madrugada: quem le o insight e a
--                 equipe da loja.
--
-- Reversivel: o job removido esta descrito acima, com nome e schedule.

DO $$
DECLARE
  j record;
  manter text[] := ARRAY[
    'dz23-barber-reminders-15min',   -- lembretes
    'sofia-review-requests',         -- pedidos de avaliacao
    'sofia-auto-insights-daily',     -- 08:00
    'sofia-content-daily'            -- 09:00
  ];
  remover text[] := ARRAY[
    'barber-reminders-hourly',
    'barber-reminders-job',
    'review-requests-job',
    'sofia-auto-insights-job',
    'sofia-content-job'
  ];
  nome text;
BEGIN
  -- so remove se o job que FICA existir de fato; senao a loja perderia o
  -- lembrete por completo, o que e pior que mandar duas vezes.
  FOREACH nome IN ARRAY manter LOOP
    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = nome) THEN
      RAISE NOTICE 'quest242: job de referencia % nao existe; nada sera removido', nome;
      RETURN;
    END IF;
  END LOOP;

  FOREACH nome IN ARRAY remover LOOP
    FOR j IN SELECT jobid, jobname, schedule FROM cron.job WHERE jobname = nome LOOP
      PERFORM cron.unschedule(j.jobid);
      RAISE NOTICE 'quest242: removido job duplicado % (%)', j.jobname, j.schedule;
    END LOOP;
  END LOOP;
END $$;
