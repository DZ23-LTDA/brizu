-- Idempotência das rotas /api: impressão digital do pedido.
-- A chave passa a ser POR USUÁRIO no código (escopo:usuário:Idempotency-Key) e
-- cada reserva guarda o SHA-256 de método, caminho (com a query) e corpo BRUTO
-- do pedido: a repetição tem de ser byte-idêntica. A mesma chave reaproveitada
-- com OUTRO pedido é recusada (422 IDEMPOTENCY_KEY_REUSED) em vez de devolver a
-- resposta gravada do primeiro. Reservas antigas (chave sem o usuário, sem
-- impressão) recusam a mesma chave enquanto valem (expires_at): nunca devolvem
-- resposta de outra conta nem executam de novo.
ALTER TABLE public.idempotency_keys
  ADD COLUMN IF NOT EXISTS request_hash text;

COMMENT ON COLUMN public.idempotency_keys.request_hash IS
  'SHA-256 (hex) de método, caminho com query e corpo bruto do pedido que reservou a chave; NULL em linhas anteriores à 20261124001740.';
