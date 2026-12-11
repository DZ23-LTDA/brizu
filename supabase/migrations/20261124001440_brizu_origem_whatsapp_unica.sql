-- Histórico da origem WhatsApp: um WHATSAPP_BOOKING_CREATED por agendamento (B9).
--
-- O agendamento pelo WhatsApp grava esse evento direto em domain_events (sem a
-- RPC emit_domain_event, que gravaria os três canais no outbox e duplicaria o
-- Google e o push). A gravação acontece no sucesso e é reposta na repetição
-- idempotente do pedido; duas repetições simultâneas poderiam gravar duas
-- linhas. O índice único torna isso atômico: a segunda recebe 23505, que o
-- código trata como "já registrado".
--
-- Histórico não se perde: se houver duplicatas antigas, as extras (todas menos
-- a mais antiga de cada agendamento) vão para domain_events_arquivo_b9, cópia
-- integral com a data do arquivamento, e só então saem de domain_events. Assim
-- o índice é SEMPRE criado. O código anterior gravava esse evento uma vez por
-- agendamento criado, então o esperado é nenhuma duplicata (arquivo vazio).
--
-- Deploy: o CREATE INDEX trava escritas em domain_events enquanto roda; aplicar
-- em horário de pouco movimento (como 001400 e 001420).

CREATE TABLE IF NOT EXISTS public.domain_events_arquivo_b9 (
  LIKE public.domain_events INCLUDING DEFAULTS,
  arquivado_em timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.domain_events_arquivo_b9 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.domain_events_arquivo_b9 FROM anon, authenticated;
COMMENT ON TABLE public.domain_events_arquivo_b9 IS
  'Cópia das linhas WHATSAPP_BOOKING_CREATED duplicadas retiradas de domain_events pela migração 20261124001440 (fica a mais antiga de cada agendamento).';

-- outbox_events.event_id aponta para domain_events com ON DELETE CASCADE: as
-- entradas de outbox dos eventos duplicados (notificações repetidas) também
-- são copiadas antes, para nada sumir sem registro.
CREATE TABLE IF NOT EXISTS public.outbox_events_arquivo_b9 (
  LIKE public.outbox_events INCLUDING DEFAULTS,
  arquivado_em timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.outbox_events_arquivo_b9 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.outbox_events_arquivo_b9 FROM anon, authenticated;
COMMENT ON TABLE public.outbox_events_arquivo_b9 IS
  'Cópia das entradas de outbox dos WHATSAPP_BOOKING_CREATED duplicados retirados pela migração 20261124001440 (apagadas em cascata junto com o evento).';

-- Tudo num bloco só (uma transação), com a tabela travada para escrita do
-- começo ao fim: nenhuma duplicata nova entra entre o arquivamento e a
-- criação do índice (com comandos soltos, uma gravação concorrente poderia
-- recriar a duplicata e derrubar o CREATE UNIQUE INDEX). SHARE ROW EXCLUSIVE
-- deixa ler e bloqueia INSERT/UPDATE/DELETE em domain_events até o fim do bloco.
-- "extras" = todas as linhas menos a mais antiga de cada agendamento; os três
-- passos do WITH enxergam o mesmo retrato do banco.
DO $b9$
BEGIN
  LOCK TABLE public.domain_events IN SHARE ROW EXCLUSIVE MODE;
  -- o outbox também: uma entrada nova apontando para um duplicado, gravada
  -- depois da cópia, seria apagada em cascata sem arquivo
  LOCK TABLE public.outbox_events IN SHARE ROW EXCLUSIVE MODE;

  WITH extras AS (
    SELECT id
      FROM (
        SELECT id,
               row_number() OVER (PARTITION BY aggregate_id ORDER BY created_at, id) AS ordem
          FROM public.domain_events
         WHERE event_type = 'WHATSAPP_BOOKING_CREATED'::public.domain_event_type
      ) numeradas
     WHERE ordem > 1
  ),
  outbox_copiado AS (
    INSERT INTO public.outbox_events_arquivo_b9
    SELECT o.*, now()
      FROM public.outbox_events o
      JOIN extras e ON e.id = o.event_id
    RETURNING id
  ),
  copiadas AS (
    INSERT INTO public.domain_events_arquivo_b9
    SELECT d.*, now()
      FROM public.domain_events d
      JOIN extras e ON e.id = d.id
    RETURNING id
  )
  -- (um INSERT dentro de WITH roda sempre e por inteiro, mesmo sem ser lido)
  DELETE FROM public.domain_events d
   USING copiadas c
   WHERE d.id = c.id;
  CREATE UNIQUE INDEX IF NOT EXISTS domain_events_whatsapp_booking_created_uniq
    ON public.domain_events (aggregate_id, event_type)
    WHERE event_type = 'WHATSAPP_BOOKING_CREATED'::public.domain_event_type;
END
$b9$;
