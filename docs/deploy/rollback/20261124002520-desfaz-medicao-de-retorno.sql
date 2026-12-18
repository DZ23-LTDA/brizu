-- Rollback da 20261124002520 (F27-7: medição de retorno).
-- Voltar o app junto: o painel chama brizu_medicao_de_retorno e o endpoint,
-- brizu_contar_passo. A contagem agregada se perde com a tabela.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_medicao_de_retorno(uuid, integer);
DROP FUNCTION IF EXISTS public.brizu_contar_passo(uuid, text);
DROP TABLE IF EXISTS private.brizu_passos_do_agendamento;

-- devolve a gravação direta exatamente como era (só se o app antigo precisar):
-- o privilégio era só de authenticated. anon aparece na política, mas nunca teve
-- INSERT na tabela; dar agora abriria o que antes estava fechado.
GRANT INSERT, UPDATE, DELETE ON public.marketplace_analytics TO authenticated;
DROP POLICY IF EXISTS "MA: anyone can insert" ON public.marketplace_analytics;
CREATE POLICY "MA: anyone can insert" ON public.marketplace_analytics
  FOR INSERT TO anon, authenticated
  WITH CHECK (shop_id IS NOT NULL AND public.shop_exists(shop_id));

COMMIT;
