-- ============================================================================
-- Alinha CHECKs que o produto já superou.
--
-- Achado por varredura sistemática: todo literal que o código grava numa coluna
-- com CHECK foi comparado com os valores realmente aceitos. Dois casos NÃO são
-- erro de código — são constraints que ficaram para trás do produto:
--
--  1. blog_posts.status: o contrato (`BlogPostStatus`), o zod da API, as abas
--     do admin ("Agendados"), a fila e o promotor de agendados usam 'scheduled'
--     e 'failed'. A coluna `scheduled_for` existe desde sempre. Sem estes dois
--     valores, agendar um post e marcar uma falha de quality gate falhavam em
--     silêncio (o UPDATE do markFailed nem checava erro).
--
--  2. whatsapp_campaign_recipients.status: o envio de campanha usa um claim
--     ATÔMICO (`UPDATE ... WHERE status='pending'` -> 'processing') para que
--     dois workers não mandem a mesma mensagem duas vezes. Sem 'processing' o
--     claim lançava no PRIMEIRO destinatário e a campanha inteira morria —
--     nenhuma campanha do Beleza jamais enviou. Remover o claim consertaria o
--     erro devolvendo uma duplicidade de mensagem; o certo é o valor existir.
--
-- Puramente ADITIVO: nenhum valor é removido, nenhuma linha existente viola.
-- ============================================================================

ALTER TABLE public.blog_posts DROP CONSTRAINT IF EXISTS blog_posts_status_check;
ALTER TABLE public.blog_posts
  ADD CONSTRAINT blog_posts_status_check
  CHECK (status = ANY (ARRAY['draft','published','archived','scheduled','failed']));

ALTER TABLE public.whatsapp_campaign_recipients
  DROP CONSTRAINT IF EXISTS whatsapp_campaign_recipients_status_check;
ALTER TABLE public.whatsapp_campaign_recipients
  ADD CONSTRAINT whatsapp_campaign_recipients_status_check
  CHECK (status = ANY (ARRAY['pending','processing','sent','delivered','read','failed','skipped']));
