-- Troca de e-mail só pelo servidor (item 1.307). Depois da 20261124003577.
--
-- Nenhuma tela pede a troca de e-mail ao Auth: o primeiro e-mail, o resgate e a troca pela plataforma vão pelo servidor. Quem tinha uma
-- sessão aberta, porém, a pedia direto (PUT /user), e o Auth mandava a mensagem ao endereço que ela escolhesse ANTES de gravar: recusar a
-- gravação não impedia o envio. Isso gastava o limite de e-mails do projeto, e ninguém mais recebia o "esqueci a senha".
--
-- O Auth confere email_change_sent_at antes de tudo: com a data no futuro ele pede para esperar, e nada sai. A data é fixa, nunca
-- 'infinity', que o Auth não sabe ler. São duas porque as provas retroativas do cadastro precisam saber se a conta já trocou de e-mail.
--
-- SOBRA: no pedido que traz e-mail e senha nova juntos, o Auth troca a senha antes, esquece a data e a mensagem sai. O banco não consegue
-- contar esses pedidos: se o pedido falha depois do envio, a contagem é desfeita junto. Por isso o código da troca nunca é guardado, e a
-- mensagem que escapa não troca nada. Sem isso ela não venceria: a validade sai da mesma data. Fechar o envio é do item 1.317.
-- Prova: tests/sql/troca-de-email-so-pelo-servidor.sql e scripts/db/prova-troca-de-email-no-auth.sh. Roteiro: item 1.307.
-- Rollback: docs/deploy/rollback/20261124003579-desfaz-troca-de-email-so-pelo-servidor.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF NOT (has_table_privilege(current_user, 'auth.users', 'TRIGGER') AND has_table_privilege(current_user, 'auth.one_time_tokens', 'TRIGGER')) THEN
    RAISE EXCEPTION '3579: sem permissão para criar gatilho em auth.users ou auth.one_time_tokens; nada foi mudado';
  END IF;
END $$;

CREATE FUNCTION private.brizu_troca_de_email_fechada(_ja_pediu boolean) RETURNS timestamptz
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$ SELECT make_timestamptz(2100, 1, CASE WHEN _ja_pediu THEN 2 ELSE 1 END, 0, 0, 0, 'UTC') $$;
COMMENT ON FUNCTION private.brizu_troca_de_email_fechada(boolean) IS
  'Brizu 3579: a data que fecha a troca de e-mail no Auth. 1º de janeiro: a conta nunca pediu troca. 2 de janeiro: já pediu.';

CREATE FUNCTION private.brizu_fechar_troca_de_email() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_nunca constant timestamptz := private.brizu_troca_de_email_fechada(false);
  v_ja constant timestamptz := private.brizu_troca_de_email_fechada(true);
BEGIN
  NEW.email_change_sent_at := CASE
    WHEN coalesce(NEW.email_change_sent_at, v_nunca) <> v_nunca THEN v_ja
    WHEN TG_OP = 'UPDATE' AND coalesce(OLD.email_change_sent_at, v_nunca) <> v_nunca THEN v_ja
    ELSE v_nunca
  END;
  NEW.email_change_token_new := '';
  NEW.email_change_token_current := '';
  RETURN NEW;
END $$;

CREATE FUNCTION private.brizu_descartar_codigo_da_troca() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$ BEGIN RETURN NULL; END $$;
REVOKE ALL ON FUNCTION private.brizu_troca_de_email_fechada(boolean), private.brizu_fechar_troca_de_email(),
  private.brizu_descartar_codigo_da_troca() FROM PUBLIC, anon, authenticated, service_role;

-- antes do preenchimento: a conta criada durante a migração também nasce fechada
CREATE TRIGGER zz_brizu_fechar_troca_de_email BEFORE INSERT OR UPDATE OF email_change_sent_at, email_change_token_new, email_change_token_current
  ON auth.users FOR EACH ROW EXECUTE FUNCTION private.brizu_fechar_troca_de_email();
CREATE TRIGGER zz_brizu_descartar_codigo_da_troca BEFORE INSERT OR UPDATE ON auth.one_time_tokens
  FOR EACH ROW WHEN (NEW.token_type IN ('email_change_token_new', 'email_change_token_current'))
  EXECUTE FUNCTION private.brizu_descartar_codigo_da_troca();
-- o pedido que estava no meio acaba aqui. A coluna email_change fica: os gatilhos da 20261124003445 e da 20261124003572 olham para ela, e
-- sem os dois códigos ela não abre nada
UPDATE auth.users SET email_change_sent_at = email_change_sent_at;

DELETE FROM auth.one_time_tokens WHERE token_type IN ('email_change_token_new', 'email_change_token_current');

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3579: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'private.brizu_cadastro_provas_retroativas()',
  'u.email_change_sent_at IS NULL',
  'coalesce(u.email_change_sent_at, private.brizu_troca_de_email_fechada(false)) = private.brizu_troca_de_email_fechada(false)');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

DO $$
DECLARE
  v_abertas bigint;
BEGIN
  SELECT count(*) INTO v_abertas FROM auth.users u
   WHERE coalesce(u.email_change_sent_at, 'epoch') NOT IN (private.brizu_troca_de_email_fechada(false), private.brizu_troca_de_email_fechada(true))
      OR coalesce(u.email_change_token_new, '') <> '' OR coalesce(u.email_change_token_current, '') <> ''
      OR EXISTS (SELECT 1 FROM auth.one_time_tokens t WHERE t.user_id = u.id AND t.token_type IN ('email_change_token_new', 'email_change_token_current'));
  IF v_abertas > 0 THEN RAISE EXCEPTION '3579: % contas ainda pedem a troca de e-mail ao Auth', v_abertas; END IF;
END $$;

COMMIT;
