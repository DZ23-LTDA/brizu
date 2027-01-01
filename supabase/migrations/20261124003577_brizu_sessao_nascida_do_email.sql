-- Quem tem só a senha não tranca a dona fora: o limite do segundo fator passa a saber de onde a sessão nasceu.
--
-- As tentativas do segundo fator eram contadas por CONTA, antes de tudo, e a sessão que ainda deve o fator também conta. Quem roubou a
-- senha repetia os pedidos até encher a conta: a dona não recebia o código, não o conferia nem usava código de recuperação. E, desde a
-- 20261124003572, a senha nova do "esqueci a senha" também pede o fator: a senha vazada continuava valendo.
--   1. A sessão que nasce do link ou do código mandado ao e-mail da conta ganha uma marca. Quem a grava é o banco, na transação em que o
--      Auth aceita o link: ele esvazia recovery_token e cria a sessão juntos. O navegador não informa nada.
--   2. O Auth usa a mesma coluna nos links que o NOSSO servidor gera (WhatsApp, chave de acesso e suporte), que não provam a caixa de
--      e-mail. O servidor registra o resumo de cada um antes de usar, e link registrado não ganha a marca.
--   3. As tentativas contam primeiro por sessão, e depois por IP e por conta, em três contas separadas: a comum (senha, SMS, WhatsApp e
--      tudo que não tem prova), a do e-mail e a do Google ou Apple. A comum não gasta as outras.
--   4. O código de 6 números tem no máximo 100 tentativas por dia em cada uma: 1 chance em 10.000 por dia, abrindo quantas sessões quiser.
--   5. Quem tem a senha também podia entrar e sair de todos os aparelhos em laço (POST /logout?scope=global): a sessão que a dona abria pelo
--      link caía antes do código. Aceito o link em conta com segundo fator, as outras sessões saem e, por até 30 minutos, só o link do
--      e-mail abre outra. A recuperação acaba com a senha nova, com a saída daquela sessão ou no prazo, e não depende de o fator continuar.
--   6. A saída de 7 dias (20261124003538) tirava o fator e deixava valendo a senha, que pode ser a roubada. Agora a senha cai junto.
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

-- a marca morre com a sessão. recupera_desde: a hora em que esta sessão começou a recuperar a conta; nulo quando não está recuperando
CREATE TABLE private.brizu_sessoes_do_email (
  session_id uuid PRIMARY KEY REFERENCES auth.sessions (id) ON DELETE CASCADE,
  recupera_desde timestamptz
);
-- so_conferencia: o código que a pessoa digitou e o servidor confere. A sessão dele sai logo em seguida e não é entrada de ninguém.
-- Vale por 1 minuto: se a conferência falhar, o link do mesmo e-mail volta a ser link
CREATE TABLE private.brizu_links_do_servidor (
  resumo bytea PRIMARY KEY,
  so_conferencia boolean NOT NULL DEFAULT false,
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.now()
);
ALTER TABLE private.brizu_sessoes_do_email ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_links_do_servidor ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_sessoes_do_email, private.brizu_links_do_servidor FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_sessoes_do_email IS
  'Brizu 3577: sessões que nasceram do link ou do código mandado ao e-mail da conta. Só os gatilhos do banco gravam.';
COMMENT ON TABLE private.brizu_links_do_servidor IS
  'Brizu 3577: links gerados e códigos conferidos pelo servidor, que não abrem a recuperação da conta. Só o resumo, por 1 dia.';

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

-- O Auth guarda só o resumo do código do e-mail: sha224 do endereço com o código. Falso: não é o código que a conta espera agora
CREATE FUNCTION public.brizu_registrar_codigo_do_servidor(_user_id uuid, _codigo text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO private.brizu_links_do_servidor (resumo, so_conferencia)
  SELECT pg_catalog.sha256(pg_catalog.convert_to(u.recovery_token, 'UTF8')), true FROM auth.users u
   WHERE u.id = _user_id AND u.recovery_token = pg_catalog.encode(pg_catalog.sha224(pg_catalog.convert_to(u.email || _codigo, 'UTF8')), 'hex')
  ON CONFLICT (resumo) DO UPDATE SET so_conferencia = true, criado_em = pg_catalog.now();
  RETURN FOUND;
END;
$$;
COMMENT ON FUNCTION public.brizu_registrar_codigo_do_servidor(uuid, text) IS
  'Brizu 3577: chamada antes de o servidor conferir no Auth o código do e-mail. A sessão da conferência não tira ninguém da conta. Só o servidor.';

-- a sessão que está recuperando a conta, se houver
CREATE FUNCTION public.brizu_sessao_em_recuperacao(_user_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT m.session_id FROM private.brizu_sessoes_do_email m JOIN auth.sessions s ON s.id = m.session_id
   WHERE s.user_id = _user_id AND m.recupera_desde > pg_catalog.now() - interval '30 minutes';
$$;
COMMENT ON FUNCTION public.brizu_sessao_em_recuperacao(uuid) IS
  'Brizu 3577: a sessão que está recuperando a conta, por até 30 minutos. Enquanto ela existe, só o link do e-mail abre outra. Só o servidor.';

-- as outras sessões saem, e a conta fica com esta até a senha nova
CREATE FUNCTION private.brizu_comecar_recuperacao(_user_id uuid, _sessao uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE private.brizu_sessoes_do_email m SET recupera_desde = NULL
    FROM auth.sessions s WHERE s.id = m.session_id AND s.user_id = _user_id AND m.recupera_desde IS NOT NULL;
  DELETE FROM auth.sessions s WHERE s.user_id = _user_id AND s.id <> _sessao;
  INSERT INTO private.brizu_sessoes_do_email AS m (session_id, recupera_desde) VALUES (_sessao, clock_timestamp())
  ON CONFLICT (session_id) DO UPDATE SET recupera_desde = EXCLUDED.recupera_desde;
END;
$$;

-- O Auth aceitou o link: só recovery_token fica vazio. Na troca de senha, na conta apagada e na limpeza da entrada pelo Google, a data do
-- envio também muda, e nenhuma delas é prova do e-mail
CREATE FUNCTION private.brizu_link_do_email_aceito()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_so_conferencia boolean;
BEGIN
  IF session_user = 'supabase_auth_admin' AND NEW.recovery_sent_at IS NOT NULL AND NEW.recovery_sent_at = OLD.recovery_sent_at THEN
    SELECT l.so_conferencia INTO v_so_conferencia FROM private.brizu_links_do_servidor l
     WHERE l.resumo = sha256(convert_to(OLD.recovery_token, 'UTF8'))
       AND (NOT l.so_conferencia OR l.criado_em > now() - interval '1 minute');
    IF NOT FOUND OR v_so_conferencia THEN
      -- vale só até o fim desta transação
      PERFORM set_config('brizu.link_do_email', CASE WHEN v_so_conferencia THEN 'codigo:' ELSE 'link:' END || NEW.id, true);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION private.brizu_recusar_entrada_na_recuperacao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF session_user <> 'supabase_auth_admin' THEN RETURN NEW; END IF;
  -- a entrada que já tinha conferido a senha espera aqui o link que está sendo aceito, e o contrário. É a trava que o Auth pega logo depois,
  -- em last_sign_in_at: uma mais fraca aqui daria impasse entre duas entradas da mesma conta
  PERFORM 1 FROM auth.users u WHERE u.id = NEW.user_id FOR NO KEY UPDATE;
  IF current_setting('brizu.link_do_email', true) IN ('link:' || NEW.user_id, 'codigo:' || NEW.user_id) THEN RETURN NEW; END IF;
  -- em outro comando, para enxergar o que foi gravado durante a espera
  IF public.brizu_sessao_em_recuperacao(NEW.user_id) IS NOT NULL THEN RAISE EXCEPTION 'recuperacao_em_andamento'; END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION private.brizu_marcar_sessao_do_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF current_setting('brizu.link_do_email', true) = 'link:' || NEW.user_id THEN
    PERFORM set_config('brizu.link_do_email', '', true);
    IF public.brizu_segundo_fator_da_conta(NEW.user_id) = 'nenhum' THEN
      INSERT INTO private.brizu_sessoes_do_email (session_id) VALUES (NEW.id);
    ELSE
      PERFORM private.brizu_comecar_recuperacao(NEW.user_id, NEW.id);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

-- Um "sair de todos os aparelhos" que o Auth já tinha aceitado termina depois do link e levaria a sessão nova. O Auth corta todo pedido em
-- 10 segundos: passados 30, não resta nenhum. A conta apagada leva a sessão junto
CREATE FUNCTION private.brizu_segurar_sessao_da_recuperacao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF session_user = 'supabase_auth_admin'
     AND EXISTS (SELECT 1 FROM private.brizu_sessoes_do_email m WHERE m.session_id = OLD.id AND m.recupera_desde > now() - interval '30 seconds')
     AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.user_id) THEN
    RETURN NULL;
  END IF;
  RETURN OLD;
END;
$$;

CREATE FUNCTION private.brizu_terminar_recuperacao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE private.brizu_sessoes_do_email m SET recupera_desde = NULL
    FROM auth.sessions s WHERE s.id = m.session_id AND s.user_id = NEW.id AND m.recupera_desde IS NOT NULL;
  RETURN NULL;
END;
$$;

-- sem permissão para um dos gatilhos a migração para aqui, e nada muda
CREATE TRIGGER zz_brizu_link_do_email_aceito AFTER UPDATE OF recovery_token ON auth.users
  FOR EACH ROW WHEN (OLD.recovery_token <> '' AND coalesce(NEW.recovery_token, '') = '')
  EXECUTE FUNCTION private.brizu_link_do_email_aceito();
-- toda troca de senha do Auth grava recovery_token junto. A entrada com senha pode regravar só o resumo dela (criptografia do banco do Auth),
-- e não termina nada
CREATE TRIGGER zz_brizu_terminar_recuperacao AFTER UPDATE OF recovery_token ON auth.users
  FOR EACH ROW WHEN (OLD.encrypted_password IS DISTINCT FROM NEW.encrypted_password)
  EXECUTE FUNCTION private.brizu_terminar_recuperacao();
CREATE TRIGGER aa_brizu_recusar_entrada_na_recuperacao BEFORE INSERT ON auth.sessions
  FOR EACH ROW EXECUTE FUNCTION private.brizu_recusar_entrada_na_recuperacao();
CREATE TRIGGER zz_brizu_marcar_sessao_do_email AFTER INSERT ON auth.sessions
  FOR EACH ROW EXECUTE FUNCTION private.brizu_marcar_sessao_do_email();
CREATE TRIGGER aa_brizu_segurar_sessao_da_recuperacao BEFORE DELETE ON auth.sessions
  FOR EACH ROW EXECUTE FUNCTION private.brizu_segurar_sessao_da_recuperacao();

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
-- Sessão e IP vêm antes: uma sessão só não enche a conta inteira. O IP também se separa pela origem: no Wi-Fi do salão é o mesmo para todos
CREATE FUNCTION public.brizu_tentativa_do_fator(_user_id uuid, _sessao uuid, _acao text, _ip text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_origem constant text := private.brizu_origem_da_sessao(_user_id, _sessao);
  -- sem endereço conhecido não há o que contar por IP: todos cairiam na mesma conta
  v_ip constant text := CASE WHEN coalesce(_ip, '') NOT IN ('', 'unknown')
                             THEN pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(_ip, 'UTF8')), 'hex') END;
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
     WHERE l.acao = _acao AND l.chave IS NOT NULL
     ORDER BY l.ordem
  LOOP
    IF NOT (SELECT c.allowed FROM public.rate_limit_check(
              v_chave || CASE WHEN r.de = 'sessao' THEN '' ELSE v_origem || ':' END || r.de || ':' || r.chave, r.limite, r.janela) c) THEN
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
-- a saída de 7 dias: quem a concluiu provou o e-mail duas vezes, e a senha que valia pode ser de quem a fez pedir
SELECT pg_temp.trocar(
  'public.brizu_concluir_saida_do_segundo_fator(uuid,uuid)',
  'DELETE FROM private.brizu_saidas_do_segundo_fator p WHERE p.user_id = _user_id;',
  'DELETE FROM private.brizu_saidas_do_segundo_fator p WHERE p.user_id = _user_id;
  -- 003577: sem o fator, a senha antiga sozinha abriria a conta
  UPDATE auth.users u SET encrypted_password = '''' WHERE u.id = _user_id AND u.encrypted_password <> '''';
  IF FOUND THEN PERFORM private.brizu_comecar_recuperacao(_user_id, _sessao); END IF;');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

REVOKE ALL ON FUNCTION private.brizu_link_do_email_aceito() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_marcar_sessao_do_email() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_recusar_entrada_na_recuperacao() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_segurar_sessao_da_recuperacao() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_terminar_recuperacao() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_comecar_recuperacao(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_origem_da_sessao(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_registrar_link_do_servidor(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_registrar_link_do_servidor(text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_registrar_codigo_do_servidor(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_registrar_codigo_do_servidor(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_sessao_em_recuperacao(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sessao_em_recuperacao(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_tentativa_do_fator(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_tentativa_do_fator(uuid, uuid, text, text) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
