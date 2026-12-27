-- Códigos de recuperação: para quem perdeu o aparelho do segundo fator.
--
--   1. Dez códigos por conta, cada um vale uma vez. Aqui fica só o resumo com segredo do servidor: nem quem lê o banco os usa.
--      Gerar de novo troca todos.
--   2. O código NÃO abre a conta sozinho: ele substitui o segundo fator de uma sessão que já entrou com senha, Google ou link.
--   3. Usar um código não desliga nada. Só quem acabou de usar um, e respondeu que perdeu o aparelho, desliga o segundo fator:
--      as outras sessões caem, e os códigos que sobraram também.
--   4. brizu_confirmacao_recente(): a pergunta única que o servidor faz antes de ação sensível (conta de recebimento, WhatsApp,
--      convite de equipe).
-- Sobe JUNTO com a 20261124003414: exigir o segundo fator sem esta saída trancaria quem perdeu o celular.
-- Prova: tests/sql/codigos-de-recuperacao.sql. Roteiro: item 1.155.
-- Rollback: docs/deploy/rollback/20261124003415-desfaz-codigos-de-recuperacao.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_codigos_de_recuperacao (
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  codigo_hash text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.now(),
  usado_em timestamptz,
  PRIMARY KEY (user_id, codigo_hash)
);
COMMENT ON TABLE private.brizu_codigos_de_recuperacao IS
  'Brizu 3415: resumos dos códigos de recuperação. Os da última geração; os usados ficam até a próxima.';
ALTER TABLE private.brizu_codigos_de_recuperacao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_codigos_de_recuperacao FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_gravar_codigos_de_recuperacao(_user_id uuid, _hashes text[])
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (SELECT count(DISTINCT h) FROM pg_catalog.unnest(_hashes) h WHERE h ~ '^[0-9a-f]{64}$') <> 10
     OR pg_catalog.cardinality(_hashes) <> 10 THEN
    RAISE EXCEPTION 'são dez códigos diferentes' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM auth.users u WHERE u.id = _user_id FOR UPDATE OF u;
  -- sem segundo fator, não há o que recuperar
  IF public.brizu_segundo_fator_da_conta(_user_id) = 'nenhum' THEN
    RETURN false;
  END IF;
  DELETE FROM private.brizu_codigos_de_recuperacao c WHERE c.user_id = _user_id;
  INSERT INTO private.brizu_codigos_de_recuperacao (user_id, codigo_hash) SELECT _user_id, h FROM pg_catalog.unnest(_hashes) h;
  RETURN true;
END;
$$;

CREATE FUNCTION public.brizu_codigos_de_recuperacao_restantes(_user_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT count(*)::integer FROM private.brizu_codigos_de_recuperacao c WHERE c.user_id = _user_id AND c.usado_em IS NULL;
$$;

-- usa um código no lugar do segundo fator desta sessão. Devolve quantos sobraram, ou nulo se o código não serve
CREATE FUNCTION public.brizu_usar_codigo_de_recuperacao(_user_id uuid, _sessao uuid, _codigo_hash text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- sessão de outra conta, ou que já acabou, não gasta código
  PERFORM 1 FROM auth.sessions s WHERE s.id = _sessao AND s.user_id = _user_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  UPDATE private.brizu_codigos_de_recuperacao c SET usado_em = pg_catalog.now()
   WHERE c.user_id = _user_id AND c.codigo_hash = _codigo_hash AND c.usado_em IS NULL;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF NOT private.brizu_gravar_confirmacao(_user_id, _sessao, 'recuperacao') THEN
    RAISE EXCEPTION 'a sessão acabou';
  END IF;
  RETURN public.brizu_codigos_de_recuperacao_restantes(_user_id);
END;
$$;

-- "perdi o aparelho": só logo depois de usar um código, na mesma sessão
CREATE FUNCTION public.brizu_desligar_segundo_fator_perdido(_user_id uuid, _sessao uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM auth.users u WHERE u.id = _user_id FOR UPDATE OF u;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_sessao_confirmada c
                   JOIN auth.sessions s ON s.id = c.session_id AND s.user_id = c.user_id
                  WHERE c.session_id = _sessao AND c.user_id = _user_id AND c.meio = 'recuperacao'
                    AND c.confirmada_em > pg_catalog.now() - interval '15 minutes') THEN
    RETURN false;
  END IF;
  -- o aparelho perdido pode estar conectado, e a sessão que esperava o código não pode passar a valer
  DELETE FROM auth.sessions s WHERE s.user_id = _user_id AND s.id <> _sessao;
  DELETE FROM auth.mfa_factors f WHERE f.user_id = _user_id;
  DELETE FROM private.brizu_segundo_fator_email e WHERE e.user_id = _user_id;
  DELETE FROM private.brizu_codigos_de_recuperacao c WHERE c.user_id = _user_id;
  RETURN true;
END;
$$;

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3415: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'private.brizu_cadastro_desarmar_conta(uuid)',
  'DELETE FROM public.user_passkeys WHERE user_id = _user_id;',
  'DELETE FROM public.user_passkeys WHERE user_id = _user_id;
  DELETE FROM private.brizu_codigos_de_recuperacao WHERE user_id = _user_id;');

-- confirmação extra das ações sensíveis que o servidor do app executa. A regra dos 15 minutos é a da 20261124003433, uma só
-- (plpgsql: aquela função nasce numa migração posterior a esta)
CREATE FUNCTION public.brizu_confirmacao_recente()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- sessão encerrada, ou que ainda deve o segundo fator, não confirma nada, por mais nova que seja
  RETURN public.brizu_sessao_viva() AND private.brizu_login_recente();
END;
$$;
COMMENT ON FUNCTION public.brizu_confirmacao_recente() IS
  'Brizu 3415: quem chama entrou nos últimos 15 minutos. O servidor do app pergunta antes de ação sensível.';
REVOKE ALL ON FUNCTION public.brizu_confirmacao_recente() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_confirmacao_recente() TO authenticated;

REVOKE ALL ON FUNCTION public.brizu_gravar_codigos_de_recuperacao(uuid, text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_gravar_codigos_de_recuperacao(uuid, text[]) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_codigos_de_recuperacao_restantes(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_codigos_de_recuperacao_restantes(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_usar_codigo_de_recuperacao(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_usar_codigo_de_recuperacao(uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_desligar_segundo_fator_perdido(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_desligar_segundo_fator_perdido(uuid, uuid) TO service_role;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;

NOTIFY pgrst, 'reload schema';
