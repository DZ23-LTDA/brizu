-- Uma confirmação por agendamento e canal.
--
-- Medido no banco: cada agendamento público gerava 3 entradas de push e de
-- Google e 2 de tempo real — o trigger trg_appointment_event já grava
-- realtime/google_sync/push, e a rota pública (e o booking-core) emitiam o mesmo
-- evento de novo (emit_domain_event grava os três outra vez, e a rota ainda
-- acrescentava google_sync/push/whatsapp). Uma repetição do pedido (resposta
-- perdida) somava mais um conjunto.
--
-- Agora o trigger é o emissor único (a confirmação por WhatsApp sai pela
-- rotina barber-reminders, como antes). Este índice garante no banco — inclusive com pedidos
-- simultâneos — que nenhum canal recebe APPOINTMENT_CREATED duas vezes para o
-- mesmo agendamento. Vale só para entradas criadas DEPOIS desta migração (as
-- antigas, já duplicadas, não são apagadas): a coluna nasce false nas linhas
-- existentes (sem reescrever a tabela) e true por padrão nas novas, sem nulo.
ALTER TABLE public.outbox_events
  ADD COLUMN IF NOT EXISTS confirmacao_unica boolean NOT NULL DEFAULT false;
ALTER TABLE public.outbox_events ALTER COLUMN confirmacao_unica SET DEFAULT true;

-- Duplicatas ANTIGAS ainda não enviadas (PENDING): fica a mais antiga de cada
-- agendamento e canal; as outras saem da fila como DEAD_LETTER com o motivo
-- registrado (nada é apagado). As já entregues ou em envio não são tocadas.
WITH ordenadas AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY aggregate_id, channel ORDER BY created_at, id
         ) AS n
    FROM public.outbox_events
   WHERE event_type = 'APPOINTMENT_CREATED'::public.domain_event_type
     AND status = 'PENDING'::public.outbox_status
)
UPDATE public.outbox_events o
   SET status = 'DEAD_LETTER'::public.outbox_status,
       last_error = 'duplicata_antiga_neutralizada_20261124001420'
  FROM ordenadas d
 WHERE o.id = d.id AND d.n > 1;

CREATE UNIQUE INDEX IF NOT EXISTS outbox_agendamento_criado_canal_uidx
  ON public.outbox_events (aggregate_id, channel)
  WHERE event_type = 'APPOINTMENT_CREATED'::public.domain_event_type
    AND confirmacao_unica;
