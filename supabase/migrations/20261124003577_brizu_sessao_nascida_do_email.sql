-- Quem tem só a senha não tranca a dona fora: o limite do segundo fator passa a saber de onde a sessão nasceu.
--
-- As tentativas do segundo fator eram contadas por CONTA, antes de tudo, e a sessão que ainda deve o fator também conta. Quem roubou a
-- senha repetia os pedidos até encher a conta: a dona não recebia o código, não o conferia nem usava código de recuperação. E, desde a
-- 20261124003572, a senha nova do "esqueci a senha" também pede o fator: a senha vazada continuava valendo.
--   1. A sessão que nasce do link ou do código mandado ao e-mail da conta ganha uma marca. Quem a grava é o banco, na transação em que o
--      Auth aceita o link: ele esvazia recovery_token e cria a sessão juntos. O navegador não informa nada.
--   2. O Auth usa a mesma coluna nos links que o NOSSO servidor gera (WhatsApp, chave de acesso e suporte), que não provam a caixa de
--      e-mail. O servidor registra o resumo de cada um antes de usar, e link registrado não ganha a marca.
--   3. As tentativas contam primeiro por sessão e por IP, e depois por conta, em três contas separadas: a comum (senha, SMS, WhatsApp e
--      tudo que não tem prova), a do e-mail e a do Google ou Apple. A comum não gasta as outras.
--   4. O código de 6 números tem no máximo 100 tentativas por dia em cada uma: 1 chance em 10.000 por dia, abrindo quantas sessões quiser.
-- Na dúvida, a sessão é comum. Se o Auth passar a criar a sessão em outra transação (é o que faz no fluxo PKCE), a marca não sai.
-- Prova: tests/sql/sessao-nascida-do-email.sql e scripts/db/prova-saida-da-dona-no-auth.sh. Roteiro: item 1.207.
-- Rollback: docs/deploy/rollback/20261124003577-desfaz-sessao-nascida-do-email.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regprocedure('private.brizu_auth_muda_a_conta(uuid)') IS NULL THEN
    RAISE EXCEPTION 'aplique antes a 20261124003572 (credencial pede segundo fator)';
  END IF;
END $$;

-- a marca morre com a sessão
CREATE TABLE private.brizu_sessoes_do_email (
  session_id uuid PRIMARY KEY REFERENCES auth.sessions (id) ON DELETE CASCADE
);
CREATE TABLE private.brizu_links_do_servidor (
  resumo bytea PRIMARY KEY,
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.now()
);
ALTER TABLE private.brizu_sessoes_do_email ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_links_do_servidor ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_sessoes_do_email, private.brizu_links_do_servidor FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_sessoes_do_email IS
  'Brizu 3577: sessões que nasceram do link ou do código mandado ao e-mail da conta. Só os gatilhos do banco gravam.';
COMMENT ON TABLE private.brizu_links_do_servidor IS
  'Brizu 3577: links de entrada gerados pelo servidor, que não provam o e-mail. Só o resumo, por 1 dia.';

CREATE FUNCTION public.brizu_registrar_link_do_servidor(_token text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.length(coalesce(_token, '')) < 32 THEN RAISE EXCEPTION 'link inválido' USING ERRCODE = '22023'; END IF;
  INSERT INTO private.brizu_links_do_servidor (resumo) VALUES (pg_catalog.sha256(pg_catalog.convert_to(_token, 'UTF8')))
  ON CONFLICT (resumo) DO NOTHING;
  RETURN true;
END;
$$;
COMMENT ON FUNCTION public.brizu_registrar_link_do_servidor(text) IS
  'Brizu 3577: chamada antes de usar um link gerado pelo servidor. A sessão dele não conta como nascida do e-mail. Só o servidor.';

-- O Auth aceitou o link: só recovery_token fica vazio. Na troca de senha, na conta apagada e na limpeza da entrada pelo Google, a data do
-- envio também muda, e nenhuma delas é prova do e-mail
CREATE FUNCTION private.brizu_link_do_email_aceito()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF session_user = 'supabase_auth_admin'
     AND NEW.recovery_sent_at IS NOT NULL AND NEW.recovery_sent_at = OLD.recovery_sent_at
     AND NOT EXISTS (SELECT 1 FROM private.brizu_links_do_servidor l WHERE l.resumo = sha256(convert_to(OLD.recovery_token, 'UTF8'))) THEN
    -- vale só até o fim desta transação
    PERFORM set_config('brizu.link_do_email', NEW.id::text, true);
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION private.brizu_marcar_sessao_do_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF current_setting('brizu.link_do_email', true) = NEW.user_id::text THEN
    PERFORM set_config('brizu.link_do_email', '', true);
    INSERT INTO private.brizu_sessoes_do_email (session_id) VALUES (NEW.id);
  END IF;
  RETURN NULL;
END;
$$;

-- sem permissão para um dos gatilhos a migração para aqui, e nada muda
CREATE TRIGGER zz_brizu_link_do_email_aceito AFTER UPDATE OF recovery_token ON auth.users
  FOR EACH ROW WHEN (OLD.recovery_token <> '' AND coalesce(NEW.recovery_token, '') = '')
  EXECUTE FUNCTION private.brizu_link_do_email_aceito();
CREATE TRIGGER zz_brizu_marcar_sessao_do_email AFTER INSERT ON auth.sessions
  FOR EACH ROW EXECUTE FUNCTION private.brizu_marcar_sessao_do_email();

-- de onde a sessão nasceu, pelo que o banco viu
CREATE FUNCTION private.brizu_origem_da_sessao(_usuario uuid, _sessao uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT coalesce((
    SELECT CASE
             WHEN EXISTS (SELECT 1 FROM private.brizu_sessoes_do_email m WHERE m.session_id = s.id) THEN 'email'
             WHEN EXISTS (SELECT 1 FROM auth.mfa_amr_claims a WHERE a.session_id = s.id AND a.authentication_method = 'oauth') THEN 'externo'
           END
      FROM auth.sessions s WHERE s.id = _sessao AND s.user_id = _usuario), 'comum');
$$;

-- Conta uma tentativa. "pode"; "aguarde"; ou "use_o_email": a conta comum encheu, e o link do e-mail é a saída.
-- Sessão e IP vêm antes: uma sessão só não enche a conta inteira
CREATE FUNCTION public.brizu_tentativa_do_fator(_user_id uuid, _sessao uuid, _acao text, _ip text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_origem constant text := private.brizu_origem_da_sessao(_user_id, _sessao);
  v_ip constant text := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(coalesce(_ip, ''), 'UTF8')), 'hex');
  v_chave constant text := 'segundo-fator:' || _acao || ':';
  r record;
BEGIN
  IF _user_id IS NULL OR _sessao IS NULL OR _acao IS NULL
     OR _acao NOT IN ('pedir', 'conferir', 'recuperar', 'saida', 'saida-conferir') THEN
    RAISE EXCEPTION 'pedido inválido' USING ERRCODE = '22023';
  END IF;
  FOR r IN
    SELECT l.de, l.chave, l.limite, l.janela
      FROM (VALUES
        (1, 'pedir', 'sessao', _sessao::text, 5, 3600),
        (1, 'conferir', 'sessao', _sessao::text, 10, 900),
        (1, 'recuperar', 'sessao', _sessao::text, 5, 900),
        (2, 'pedir', 'ip', v_ip, 30, 3600),
        (2, 'saida', 'ip', v_ip, 30, 3600),
        (2, 'conferir', 'ip', v_ip, 60, 900),
        (2, 'recuperar', 'ip', v_ip, 60, 900),
        (2, 'saida-conferir', 'ip', v_ip, 60, 900),
        (3, 'pedir', 'conta', _user_id::text, 10, 3600),
        (3, 'conferir', 'conta', _user_id::text, 20, 900),
        (4, 'conferir', 'conta-dia', _user_id::text, 100, 86400),
        (3, 'recuperar', 'conta', _user_id::text, 10, 900),
        -- cada pedido de saída invalida o link que a dona acabou de receber: o Auth guarda um por conta
        (3, 'saida', 'conta', _user_id::text, CASE v_origem WHEN 'comum' THEN 3 ELSE 5 END, CASE v_origem WHEN 'comum' THEN 86400 ELSE 3600 END),
        (3, 'saida-conferir', 'conta', _user_id::text, 5, 900)
      ) l(ordem, acao, de, chave, limite, janela)
     WHERE l.acao = _acao
     ORDER BY l.ordem
  LOOP
    IF NOT (SELECT c.allowed FROM public.rate_limit_check(
              v_chave || CASE WHEN r.de LIKE 'conta%' THEN v_origem || ':' ELSE '' END || r.de || ':' || r.chave, r.limite, r.janela) c) THEN
      RETURN CASE
        WHEN r.de <> 'ip' AND v_origem = 'comum' AND EXISTS (
               SELECT 1 FROM auth.users u
                WHERE u.id = _user_id AND u.email_confirmed_at IS NOT NULL AND u.email <> '' AND u.email !~* '@dz23[.]local$')
          THEN 'use_o_email'
        ELSE 'aguarde'
      END;
    END IF;
  END LOOP;
  RETURN 'pode';
END;
$$;
COMMENT ON FUNCTION public.brizu_tentativa_do_fator(uuid, uuid, text, text) IS
  'Brizu 3577: conta uma tentativa do segundo fator por sessão, IP e conta, separada pela origem da sessão. Só o servidor.';

-- os prazos, na lista única (20261124003382)
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3577: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_links_do_servidor'', ''criado_em < pg_catalog.now() - interval ''''1 day''''''),');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

REVOKE ALL ON FUNCTION private.brizu_link_do_email_aceito() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_marcar_sessao_do_email() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_origem_da_sessao(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_registrar_link_do_servidor(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_registrar_link_do_servidor(text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_tentativa_do_fator(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_tentativa_do_fator(uuid, uuid, text, text) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
