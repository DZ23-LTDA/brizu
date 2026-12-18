-- Cobrança do cliente final pela subconta (plano B11): cada rodada de pagamento
-- guarda para qual subconta Stripe o dinheiro vai e o corpo exato da sessão do
-- Checkout. Repetir a rodada reenvia o mesmo corpo com a mesma chave (a Stripe
-- devolve a mesma sessão); uma sessão só é reaproveitada se valor, taxa e destino
-- forem os de agora, senão é expirada antes de abrir outra. Colunas novas e
-- opcionais: não mexem em linhas existentes. A unicidade da rodada já vem de
-- customer_payments_shop_idempotency_uidx (shop_id, idempotency_key).
ALTER TABLE public.customer_payments
  ADD COLUMN IF NOT EXISTS stripe_destination_account text,
  ADD COLUMN IF NOT EXISTS stripe_checkout_params jsonb;

COMMENT ON COLUMN public.customer_payments.stripe_destination_account IS
  'Subconta Stripe (acct_...) que recebe esta rodada; gravada pelo servidor antes da sessão.';
COMMENT ON COLUMN public.customer_payments.stripe_checkout_params IS
  'Corpo da criação da sessão do Checkout, congelado antes da Stripe; repetições usam este mesmo corpo.';
