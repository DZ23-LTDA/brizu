-- "Esse e-mail já tem conta?" numa leitura só (R63, lote 2, item B).
--
-- Antes, quatro caminhos do servidor perguntavam isso varrendo o Auth com
-- auth.admin.listUsers: três liam SÓ a primeira página (200 a 1.000 contas) e o acesso do
-- profissional parava em 20 páginas. Com mais contas que isso, uma conta existente era tratada como
-- inexistente: convite duplicado, dono novo no lugar da conta que já existia na recuperação da
-- loja, ou erro no lugar de "entre na sua conta". Também ignoravam o erro da leitura (lista
-- vazia = "não existe").
--
-- public.brizu_conta_por_email(_email) devolve o id da conta com esse e-mail, ou NULL:
--   * e-mail comparado em minúsculas e sem espaços nas pontas, dos DOIS lados;
--   * conta apagada (deleted_at) não conta;
--   * e-mail com mais de uma linha (conta comum e SSO): volta a conta COMUM primeiro, depois a mais
--     antiga, depois o menor id (resultado estável);
--   * diferente da brizu_passkey_conta_por_email, NÃO exclui SSO: aqui a pergunta é "já existe
--     conta?", e conta SSO também é conta.
-- Só o servidor (service_role) executa; navegador anônimo e logado, não. Quem chama a função e
-- devolve a diferença "existe/não existe" a alguém já é gestão da loja ou da plataforma, ou dono de
-- um convite de reivindicação (src/lib/conta/conta-por-email.server.ts, teste dos chamadores).
-- Desfazer: docs/deploy/rollback/20261124003152-desfaz-conta-por-email.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.brizu_conta_por_email(_email text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT u.id
    FROM auth.users AS u
   WHERE lower(btrim(u.email)) = lower(btrim(_email))
     AND lower(btrim(_email)) <> ''
     AND u.deleted_at IS NULL
   ORDER BY u.is_sso_user ASC, u.created_at ASC, u.id ASC
   LIMIT 1
$$;
COMMENT ON FUNCTION public.brizu_conta_por_email(text) IS
  'Id da conta (não apagada) com este e-mail, comum antes de SSO, ou NULL. Só o servidor executa: acesso à loja, recuperação do dono, reivindicação e acesso do profissional deixam de varrer o Auth com listUsers (R63, 20261124003152).';
ALTER FUNCTION public.brizu_conta_por_email(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_conta_por_email(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_conta_por_email(text) TO service_role;

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_conta_por_email(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_conta_por_email(text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_conta_por_email(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões erradas em brizu_conta_por_email';
  END IF;
END $$;

COMMIT;
