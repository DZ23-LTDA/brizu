-- Fidelidade: criar recompensa é idempotente por INTENÇÃO.
--
-- A criação passa pela server function createLoyaltyReward (a equipe só tem
-- SELECT em loyalty_rewards). Sem chave, um retry depois de resposta perdida
-- (ou um duplo clique) criava DUAS recompensas iguais. Agora a tela
-- manda uma chave estável por intenção e o banco garante uma recompensa por
-- (loja, chave): a 2ª tentativa com a mesma chave devolve a recompensa já
-- criada; a mesma chave com conteúdo diferente é recusada pela server function.
--
-- Recompensas antigas ficam sem chave (NULL) e não entram na unicidade.
-- Não mexe em função nem em grant (a ACL do corte não muda).

ALTER TABLE public.loyalty_rewards
  ADD COLUMN IF NOT EXISTS idempotency_key text;

ALTER TABLE public.loyalty_rewards
  DROP CONSTRAINT IF EXISTS loyalty_rewards_idempotency_key_formato;
ALTER TABLE public.loyalty_rewards
  ADD CONSTRAINT loyalty_rewards_idempotency_key_formato
  CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 8 AND 200);

-- uma recompensa por (loja, chave); a mesma chave em outra loja é outra intenção
CREATE UNIQUE INDEX IF NOT EXISTS uq_loyalty_rewards_loja_chave
  ON public.loyalty_rewards (shop_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

COMMENT ON COLUMN public.loyalty_rewards.idempotency_key IS
  'Chave de intenção da criação (createLoyaltyReward): retry com a mesma chave devolve a recompensa já criada. Única por loja; NULL nas antigas.';

-- Confere o que esta migração promete (falha o deploy se algo não ficou de pé).
DO $confere$
DECLARE
  v_indice text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'loyalty_rewards'
       AND column_name = 'idempotency_key' AND data_type = 'text'
  ) THEN
    RAISE EXCEPTION 'loyalty_rewards.idempotency_key não existe';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.loyalty_rewards'::regclass
       AND conname = 'loyalty_rewards_idempotency_key_formato' AND contype = 'c'
  ) THEN
    RAISE EXCEPTION 'CHECK loyalty_rewards_idempotency_key_formato ausente';
  END IF;

  SELECT pg_get_indexdef(i.indexrelid) INTO v_indice
    FROM pg_index i
   WHERE i.indexrelid = to_regclass('public.uq_loyalty_rewards_loja_chave')
     AND i.indrelid = 'public.loyalty_rewards'::regclass
     AND i.indisunique;
  IF v_indice IS NULL
     OR v_indice NOT LIKE '%(shop_id, idempotency_key)%'
     OR v_indice NOT LIKE '%WHERE (idempotency_key IS NOT NULL)%' THEN
    RAISE EXCEPTION 'índice único parcial (shop_id, idempotency_key) ausente ou diferente: %', v_indice;
  END IF;
END
$confere$;
