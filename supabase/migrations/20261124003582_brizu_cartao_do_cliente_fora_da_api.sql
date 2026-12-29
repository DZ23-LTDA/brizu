-- Os identificadores da Stripe da ficha (clients.stripe_customer_id e default_payment_method_id) e quem a
-- arquivou (archived_by) saem da leitura pela API (auditoria de segurança pedida pela dona, "exposição de dados").
--
-- Antes: authenticated tinha SELECT na tabela inteira. A RLS filtra LINHAS, não colunas: qualquer pessoa da equipe
-- (is_shop_staff) lia as três colunas de todas as fichas da loja, e o cliente as da própria ficha, com um GET em
-- /rest/v1/clients. Com o identificador não se cobra ninguém (falta a chave secreta), mas ele liga a pessoa ao
-- cadastro dela na Stripe e não serve a tela nenhuma.
--
-- Agora: SELECT por coluna, em tudo que existe quando ela roda menos as três; por isso vem depois das migrações que
-- somaram colunas em clients. Rodar de novo dá o mesmo resultado. Também não dá para filtrar, ordenar nem pedir de
-- volta (RETURNING) por elas. O servidor (service_role) continua lendo: é ele que cadastra o cartão e cobra a falta.
-- A escrita não muda: os gatilhos da 20261124001660 e do arquivamento já a recusam pela API.
--
-- COLUNA NOVA em clients nasce SEM leitura pela API: a migração que a criar dá GRANT SELECT (coluna) se alguma tela
-- a ler (tests/sql/cartao-do-cliente-fora-da-api.sql cobra a decisão). E SELECT * em clients pela sessão falha.
-- Desfazer: docs/deploy/rollback/20261124003582-desfaz-cartao-do-cliente-fora-da-api.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

REVOKE SELECT ON public.clients FROM PUBLIC, anon, authenticated;
DO $$
DECLARE v_colunas text;
BEGIN
  SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum)
    INTO v_colunas
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.clients'::regclass
     AND a.attnum > 0
     AND NOT a.attisdropped
     AND a.attname NOT IN ('stripe_customer_id', 'default_payment_method_id', 'archived_by');
  EXECUTE format('GRANT SELECT (%s) ON public.clients TO authenticated', v_colunas);
END $$;

COMMENT ON COLUMN public.clients.stripe_customer_id IS
  'Cadastro da pessoa na Stripe. Só o servidor lê (20261124003582): authenticated não tem SELECT nesta coluna.';
COMMENT ON COLUMN public.clients.default_payment_method_id IS
  'Cartão salvo na Stripe. Só o servidor lê (20261124003582): authenticated não tem SELECT nesta coluna.';
COMMENT ON COLUMN public.clients.archived_by IS
  'Authenticated primary owner who archived the client. Cleared on reactivation. Só o servidor lê (20261124003582): authenticated não tem SELECT nesta coluna.';

COMMIT;
