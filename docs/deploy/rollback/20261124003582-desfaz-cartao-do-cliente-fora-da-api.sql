-- Rollback da 20261124003582 (cartão do cliente fora da API).
-- Devolve a leitura da tabela inteira a authenticated: a equipe volta a ler pela
-- API os identificadores da Stripe das fichas. O app não precisa voltar antes:
-- ele não pede essas colunas pela sessão. Nenhum dado muda.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- tira os privilégios por coluna junto e devolve o da tabela
REVOKE SELECT ON public.clients FROM authenticated;
GRANT SELECT ON public.clients TO authenticated;

COMMENT ON COLUMN public.clients.stripe_customer_id IS NULL;
COMMENT ON COLUMN public.clients.default_payment_method_id IS NULL;
COMMENT ON COLUMN public.clients.archived_by IS
  'Authenticated primary owner who archived the client. Cleared on reactivation.';

COMMIT;
