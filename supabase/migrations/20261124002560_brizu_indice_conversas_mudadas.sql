-- Fila do Atendimento (atualização incremental): a cada 8 s a tela pede as
-- conversas da loja com updated_at a partir da última marca. Sem índice, o banco
-- percorre todas as conversas da loja a cada pedido.
--
-- Sem CONCURRENTLY: a migração roda em transação. O CREATE INDEX trava a ESCRITA
-- na tabela durante TODA a construção (o lock_timeout só limita a espera pela
-- trava). Com até 200 mil linhas isso dura poucos segundos; acima disso a
-- migração RECUSA e o índice é criado antes, fora de transação:
--   CREATE INDEX CONCURRENTLY idx_wa_conv_shop_updated
--     ON public.whatsapp_conversations (shop_id, updated_at);
-- Um índice com o mesmo nome, mas inválido (criação interrompida) ou com outra
-- definição, também é recusado, em vez de ser aceito em silêncio.
-- updated_at é mantido pelo gatilho trg_wa_conv_updated; com ele indexado, a
-- atualização da conversa deixa de ser HOT (custo de escrita aceito).

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
DECLARE
  v_indice regclass := to_regclass('public.idx_wa_conv_shop_updated');
BEGIN
  IF v_indice IS NULL THEN
    IF (SELECT count(*) FROM (SELECT 1 FROM public.whatsapp_conversations LIMIT 200001) t) > 200000 THEN
      RAISE EXCEPTION 'whatsapp_conversations tem mais de 200 mil linhas: crie o índice antes, fora de transação, com CREATE INDEX CONCURRENTLY (veja o cabeçalho da 20261124002560)';
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
     WHERE i.indexrelid = v_indice AND i.indisvalid
       -- a definição INTEIRA: recusa único, parcial, com INCLUDE ou em outra tabela
       AND pg_catalog.pg_get_indexdef(i.indexrelid) =
           'CREATE INDEX idx_wa_conv_shop_updated ON public.whatsapp_conversations USING btree (shop_id, updated_at)'
  ) THEN
    RAISE EXCEPTION 'idx_wa_conv_shop_updated existe inválido ou com outra definição: DROP INDEX public.idx_wa_conv_shop_updated e rode de novo';
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_wa_conv_shop_updated
  ON public.whatsapp_conversations (shop_id, updated_at);

COMMENT ON INDEX public.idx_wa_conv_shop_updated IS
  'Brizu: mudanças da fila do Atendimento (shop_id, updated_at >= marca).';

COMMIT;
