-- Segundo fator pedido em toda entrada, e cobrado no banco. Chave de acesso não deixa a conta sem saída.
--
--   1. Conta com segundo fator e sessão sem ele: brizu_sessao_viva() responde false. É a função por onde passam a API
--      (20261124002830), o Storage (3080), o Realtime (3085) e o servidor do app. Quem não ativou nada não nota diferença.
--   2. Dois segundos fatores: o aplicativo autenticador, que é do Auth (auth.mfa_factors), e o código por e-mail, que nasce
--      aqui. Vale um por vez. Enquanto o de e-mail está ligado, o autenticador sozinho não basta: o Auth deixa cadastrar um com
--      a sessão que só tem a senha, e quem roubou a senha pularia o código do e-mail.
--   3. O que confirma uma sessão fora do Auth (chave de acesso com a pessoa confirmada, código do e-mail, código de recuperação)
--      é gravado só pelo servidor, preso ao session_id. Apagada a sessão, o registro não vale mais nada.
--   4. Tirar o segundo fator encerra as sessões que esperavam por ele: senão, elas passariam a valer.
--   5. Remover a última chave de acesso de uma conta sem outro meio de entrar é recusado, com a conta presa.
-- /platform continua exigindo o autenticador (aal2 no token): nada aqui muda isso.
-- Prova: tests/sql/segundo-fator-no-login.sql e tests/sql/ultima-chave-concorrencia.sh. Roteiro: item 1.154.
-- Rollback: docs/deploy/rollback/20261124003414-desfaz-segundo-fator-no-login.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_segundo_fator_email (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  ativado_em timestamptz NOT NULL DEFAULT pg_catalog.now()
);
COMMENT ON TABLE private.brizu_segundo_fator_email IS
  'Brizu 3414: contas que escolheram o código por e-mail como segundo fator. A linha existe enquanto ele está ligado.';

CREATE TABLE private.brizu_sessao_confirmada (
  session_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  meio text NOT NULL CHECK (meio IN ('chave', 'codigo_email', 'recuperacao', 'suporte')),
  confirmada_em timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX brizu_sessao_confirmada_conta ON private.brizu_sessao_confirmada (user_id);
COMMENT ON TABLE private.brizu_sessao_confirmada IS
  'Brizu 3414: sessões que passaram pelo segundo fator fora do Auth. Só o servidor grava. Sem a sessão, a linha não vale.';

CREATE TABLE private.brizu_codigo_do_segundo_fator (
  session_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  codigo_hash text NOT NULL,
  tentativas smallint NOT NULL DEFAULT 0,
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX brizu_codigo_do_segundo_fator_conta ON private.brizu_codigo_do_segundo_fator (user_id);
COMMENT ON TABLE private.brizu_codigo_do_segundo_fator IS
  'Brizu 3414: o código que foi ao e-mail, um por sessão. Só o resumo, 10 minutos e 5 tentativas.';

ALTER TABLE private.brizu_segundo_fator_email ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_sessao_confirmada ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_codigo_do_segundo_fator ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_segundo_fator_email, private.brizu_sessao_confirmada, private.brizu_codigo_do_segundo_fator
  FROM PUBLIC, anon, authenticated, service_role;

-- a regra entra na consulta que já existe, com a sessão e a conta na mão: nenhuma leitura a mais para quem não tem fator além de
-- duas buscas por índice. O CASE para na primeira que decide
-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3414: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'public.brizu_sessao_viva()',
  'AND u.deleted_at IS NULL',
  'AND u.deleted_at IS NULL
       -- segundo fator (20261124003414)
       AND CASE
             WHEN EXISTS (SELECT 1 FROM private.brizu_segundo_fator_email e WHERE e.user_id = s.user_id)
               THEN EXISTS (SELECT 1 FROM private.brizu_sessao_confirmada c WHERE c.session_id = s.id AND c.user_id = s.user_id)
             WHEN s.aal::text IN (''aal2'', ''aal3'') THEN true
             WHEN EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id = s.user_id AND f.status::text = ''verified'')
               THEN EXISTS (SELECT 1 FROM private.brizu_sessao_confirmada c
                             WHERE c.session_id = s.id AND c.user_id = s.user_id AND c.meio <> ''codigo_email'')
             ELSE true
           END');

-- a sessão existe e a conta está em ordem, mas falta o segundo fator: a tela pede o código em vez de mandar entrar de novo
CREATE FUNCTION public.brizu_segundo_fator_pendente()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT NOT public.brizu_sessao_viva() AND EXISTS (
    SELECT 1
      FROM auth.sessions s
      JOIN auth.users u ON u.id = s.user_id
     WHERE s.id::text = pg_catalog.lower(auth.jwt() ->> 'session_id')
       AND s.user_id::text = auth.jwt() ->> 'sub'
       AND (s.not_after IS NULL OR s.not_after > pg_catalog.now())
       AND (u.banned_until IS NULL OR u.banned_until <= pg_catalog.now())
       AND u.deleted_at IS NULL
  );
$$;
COMMENT ON FUNCTION public.brizu_segundo_fator_pendente() IS
  'Brizu 3414: a sessão de quem chama só não vale porque falta o segundo fator.';

-- o motivo vai na mensagem. O 401 fica: para a API, a sessão continua recusada
CREATE OR REPLACE FUNCTION public.brizu_barrar_sessao_revogada()
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  IF NOT public.brizu_sessao_viva() THEN
    RAISE SQLSTATE 'PT401' USING MESSAGE =
      CASE WHEN public.brizu_segundo_fator_pendente() THEN 'falta_segundo_fator' ELSE 'sessao_encerrada' END;
  END IF;
END;
$fn$;

-- grava a confirmação. Aproveita para tirar da conta o que ficou de sessões que já não existem
CREATE FUNCTION private.brizu_gravar_confirmacao(_user_id uuid, _sessao uuid, _meio text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM auth.sessions s WHERE s.id = _sessao AND s.user_id = _user_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  DELETE FROM private.brizu_sessao_confirmada c
   WHERE c.user_id = _user_id AND NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id = c.session_id);
  INSERT INTO private.brizu_sessao_confirmada AS c (session_id, user_id, meio) VALUES (_sessao, _user_id, _meio)
  ON CONFLICT (session_id) DO UPDATE SET meio = EXCLUDED.meio, confirmada_em = pg_catalog.now()
    WHERE c.user_id = EXCLUDED.user_id;
  RETURN FOUND;
END;
$$;

-- o servidor abriu esta sessão com uma chave de acesso, e o aparelho confirmou a pessoa (digital, rosto ou PIN)
CREATE FUNCTION public.brizu_sessao_por_chave(_user_id uuid, _sessao uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.brizu_gravar_confirmacao(_user_id, _sessao, 'chave');
$$;

-- que segundo fator esta conta usa, para a tela pedir o certo
CREATE FUNCTION public.brizu_segundo_fator_da_conta(_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM private.brizu_segundo_fator_email e WHERE e.user_id = _user_id) THEN 'email'
    WHEN EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id = _user_id AND f.status::text = 'verified') THEN 'aplicativo'
    ELSE 'nenhum'
  END;
$$;

-- guarda o código que o servidor vai mandar. Serve para entrar e para ligar o código por e-mail
CREATE FUNCTION public.brizu_pedir_codigo_do_segundo_fator(_user_id uuid, _sessao uuid, _codigo_hash text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF _codigo_hash IS NULL OR _codigo_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'código inválido' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM auth.users u
   WHERE u.id = _user_id AND u.deleted_at IS NULL AND u.email_confirmed_at IS NOT NULL
     AND u.email IS NOT NULL AND u.email !~* '@dz23[.]local$'
     FOR UPDATE OF u;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id = _sessao AND s.user_id = _user_id) THEN
    RETURN 'nao_se_aplica';
  END IF;
  -- quem usa o aplicativo não troca para o caminho mais fraco: nem para entrar, nem para ligar
  IF public.brizu_segundo_fator_da_conta(_user_id) = 'aplicativo' THEN
    RETURN 'nao_se_aplica';
  END IF;
  DELETE FROM private.brizu_codigo_do_segundo_fator c
   WHERE c.user_id = _user_id AND c.criado_em < pg_catalog.now() - interval '10 minutes';
  IF EXISTS (SELECT 1 FROM private.brizu_codigo_do_segundo_fator c
              WHERE c.session_id = _sessao AND c.criado_em > pg_catalog.now() - interval '1 minute') THEN
    RETURN 'aguarde';
  END IF;
  INSERT INTO private.brizu_codigo_do_segundo_fator (session_id, user_id, codigo_hash) VALUES (_sessao, _user_id, _codigo_hash)
  ON CONFLICT (session_id) DO UPDATE
    SET codigo_hash = EXCLUDED.codigo_hash, tentativas = 0, criado_em = pg_catalog.now();
  RETURN 'enviar';
END;
$$;

-- confere o código. _ligar: a pessoa está ativando o código por e-mail (o servidor já exigiu login recente)
CREATE FUNCTION public.brizu_conferir_codigo_do_segundo_fator(_user_id uuid, _sessao uuid, _codigo_hash text, _ligar boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_certo text;
  v_fator text;
BEGIN
  PERFORM 1 FROM auth.users u WHERE u.id = _user_id FOR UPDATE OF u;
  -- a tentativa conta antes de comparar
  UPDATE private.brizu_codigo_do_segundo_fator c
     SET tentativas = c.tentativas + 1
   WHERE c.session_id = _sessao AND c.user_id = _user_id AND c.tentativas < 5
     AND c.criado_em > pg_catalog.now() - interval '10 minutes'
  RETURNING c.codigo_hash INTO v_certo;
  IF v_certo IS NULL OR _codigo_hash IS NULL OR v_certo <> _codigo_hash THEN
    RETURN false;
  END IF;
  DELETE FROM private.brizu_codigo_do_segundo_fator c WHERE c.session_id = _sessao;

  v_fator := public.brizu_segundo_fator_da_conta(_user_id);
  IF v_fator = 'aplicativo' OR (v_fator = 'nenhum' AND _ligar IS NOT TRUE) THEN
    RETURN false;
  END IF;
  IF NOT private.brizu_gravar_confirmacao(_user_id, _sessao, 'codigo_email') THEN
    RETURN false;
  END IF;
  IF v_fator = 'nenhum' THEN
    INSERT INTO private.brizu_segundo_fator_email (user_id) VALUES (_user_id);
  ELSE
    -- com o código por e-mail ligado, autenticador nesta conta foi cadastrado por uma sessão que não passou por ele
    DELETE FROM auth.mfa_factors f WHERE f.user_id = _user_id;
  END IF;
  RETURN true;
END;
$$;

-- desliga o código por e-mail. Também é o passo final de quem troca pelo aplicativo: aí o autenticador já está verificado
CREATE FUNCTION public.brizu_desligar_codigo_por_email(_user_id uuid, _sessao uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM auth.users u WHERE u.id = _user_id FOR UPDATE OF u;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_sessao_confirmada c
                   JOIN auth.sessions s ON s.id = c.session_id AND s.user_id = c.user_id
                  WHERE c.session_id = _sessao AND c.user_id = _user_id) THEN
    RETURN false;
  END IF;
  DELETE FROM private.brizu_segundo_fator_email e WHERE e.user_id = _user_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- as que esperavam o código não podem passar a valer
  DELETE FROM auth.sessions s
   WHERE s.user_id = _user_id AND s.id <> _sessao
     AND NOT EXISTS (SELECT 1 FROM private.brizu_sessao_confirmada c WHERE c.session_id = s.id AND c.user_id = _user_id);
  RETURN true;
END;
$$;

-- o mesmo para o autenticador, que a pessoa remove direto no Auth
CREATE FUNCTION private.brizu_fator_removido()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.status::text = 'verified' THEN
    DELETE FROM auth.sessions s
     WHERE s.user_id = OLD.user_id AND coalesce(s.aal::text, 'aal1') = 'aal1'
       -- a confirmação por e-mail só conta enquanto é ele o segundo fator da conta, como em brizu_sessao_viva
       AND NOT EXISTS (SELECT 1 FROM private.brizu_sessao_confirmada c
                        WHERE c.session_id = s.id AND c.user_id = s.user_id
                          AND (c.meio <> 'codigo_email'
                               OR EXISTS (SELECT 1 FROM private.brizu_segundo_fator_email e WHERE e.user_id = s.user_id)));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER zz_brizu_fator_removido
  AFTER DELETE ON auth.mfa_factors
  FOR EACH ROW EXECUTE FUNCTION private.brizu_fator_removido();

-- remove uma chave de acesso, a não ser que ela seja a única porta da conta. Duas remoções juntas esperam uma à outra
CREATE FUNCTION public.brizu_remover_chave(_user_id uuid, _chave uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  u auth.users%ROWTYPE;
  v_email_certo boolean;
BEGIN
  SELECT * INTO u FROM auth.users a WHERE a.id = _user_id FOR UPDATE OF a;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.user_passkeys k WHERE k.id = _chave AND k.user_id = _user_id) THEN
    RETURN 'nao_encontrada';
  END IF;
  v_email_certo := u.email_confirmed_at IS NOT NULL AND coalesce(u.email, '') <> '' AND u.email !~* '@dz23[.]local$';
  IF NOT (
    EXISTS (SELECT 1 FROM public.user_passkeys k WHERE k.user_id = _user_id AND k.id <> _chave)
    OR (v_email_certo AND coalesce(u.encrypted_password, '') <> '')
    OR (v_email_certo AND EXISTS (SELECT 1 FROM auth.identities i
                                   WHERE i.user_id = _user_id AND i.provider IN ('google', 'apple')))
    -- quem administra estabelecimento não entra pelo código do WhatsApp (20261124003377)
    OR (u.phone_confirmed_at IS NOT NULL AND coalesce(u.phone, '') <> '' AND NOT private.brizu_conta_tem_papel(_user_id))
  ) THEN
    RETURN 'ultimo_meio';
  END IF;
  DELETE FROM public.user_passkeys k WHERE k.id = _chave AND k.user_id = _user_id;
  RETURN 'removida';
END;
$$;

-- conta desarmada: o segundo fator que outra pessoa ligou cai junto com as chaves
SELECT pg_temp.trocar(
  'private.brizu_cadastro_desarmar_conta(uuid)',
  'DELETE FROM public.user_passkeys WHERE user_id = _user_id;',
  'DELETE FROM public.user_passkeys WHERE user_id = _user_id;
  DELETE FROM private.brizu_segundo_fator_email WHERE user_id = _user_id;');

REVOKE ALL ON FUNCTION public.brizu_segundo_fator_pendente() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_segundo_fator_pendente() TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_gravar_confirmacao(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_fator_removido() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_sessao_por_chave(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sessao_por_chave(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_segundo_fator_da_conta(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_segundo_fator_da_conta(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_pedir_codigo_do_segundo_fator(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_pedir_codigo_do_segundo_fator(uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_conferir_codigo_do_segundo_fator(uuid, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_conferir_codigo_do_segundo_fator(uuid, uuid, text, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_desligar_codigo_por_email(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_desligar_codigo_por_email(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_remover_chave(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_remover_chave(uuid, uuid) TO service_role;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;

NOTIFY pgrst, 'reload schema';
