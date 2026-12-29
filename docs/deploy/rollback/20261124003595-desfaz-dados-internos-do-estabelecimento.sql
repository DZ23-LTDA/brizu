-- Rollback da 20261124003595 (item 1.314): a API volta a ler shops inteira. REABRE a exposição do CNPJ, da razão social e do resto.
-- O app não precisa voltar. Nenhum dado muda. anon e PUBLIC já não liam shops antes da ida, e seguem sem ler.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- tira os privilégios por coluna junto e devolve o da tabela
REVOKE SELECT ON public.shops FROM authenticated;
GRANT SELECT ON public.shops TO authenticated;

COMMIT;
