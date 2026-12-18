-- R111 (achado A1 do G0-R111, ALTO; decisão do orquestrador em 2026-12-14):
-- public.user_passkeys passa a ser só do servidor.
--
-- Antes, o papel authenticated tinha SELECT, INSERT, UPDATE e DELETE na tabela,
-- com políticas "auth.uid() = user_id". Quem roubasse um token de sessão (vale
-- 1 h) gravava pelo PostgREST uma credencial com a PRÓPRIA chave pública, ou
-- trocava o public_key de uma linha existente, e passava a entrar na conta da
-- vítima para sempre pelo login de passkey (que emite magic link), sem a
-- cerimônia WebAuthn e sem nenhuma regra do servidor (login recente, limite).
--
-- O app só toca na tabela pelo servidor (src/lib/passkeys.functions.ts, com o
-- cliente service_role). Aqui: tira tudo de PUBLIC, anon e authenticated e
-- derruba as quatro políticas do navegador. RLS segue ligado; sem política, o
-- banco nega tudo a quem não é service_role. Os dados não mudam.
--
-- Teto de 10 passkeys por conta no BANCO (achado do Codex, rodada 2): o
-- gatilho private.brizu_passkeys_teto trava a conta (advisory lock da
-- transação) e conta antes de cada INSERT; duas cerimônias simultâneas não
-- passam do teto. Recusa com 23514 e a mensagem brizu_passkeys_teto, que o
-- servidor traduz. Contas que já passam de 10 (não deveria haver) ficam como
-- estão; só não cadastram mais (pré-voo, passo 11).
--
-- public.passkey_challenges (os desafios do WebAuthn, que só nascem no
-- servidor depois do código do e-mail) já é só do servidor desde a
-- 20261124000200; aqui a conferência abaixo FALHA se isso tiver mudado
-- (achado do DeepSeek, rodada 3): um desafio gravado pelo navegador pularia
-- o código.
--
-- Conta por e-mail no login por passkey (achado ALTO do Codex, rodadas 8 e 9):
-- o início do login é anônimo e varria o Auth com listUsers (1.000 contas por
-- página), o que amplificava carga no GoTrue e deixava de fora quem estivesse
-- depois do teto. public.brizu_passkey_conta_por_email faz uma leitura só, pelo
-- índice único de auth.users (email, contas que não são SSO), e só o servidor
-- (service_role) executa. Devolve o id ou NULL; não diz se há passkey.
--
-- O roteiro de ACL do corte (scripts/cutover/reconciliar-acl-funcoes.sql) só
-- cobre rotinas (regerado com a função acima); a conferência desta tabela está no pré-voo (passo 11) e no
-- pós-voo (passo 3). Rollback: docs/deploy/rollback/20261124002500-desfaz-passkeys-so-servidor.sql
-- (devolve o furo; só em emergência).
BEGIN;

REVOKE ALL PRIVILEGES ON TABLE public.user_passkeys FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS "passkeys: owner delete" ON public.user_passkeys;
DROP POLICY IF EXISTS "passkeys: owner insert" ON public.user_passkeys;
DROP POLICY IF EXISTS "passkeys: owner read" ON public.user_passkeys;
DROP POLICY IF EXISTS "passkeys: owner update" ON public.user_passkeys;

ALTER TABLE public.user_passkeys ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION private.brizu_passkeys_teto()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  -- uma cerimônia por conta de cada vez: a 2ª espera a 1ª terminar e conta de novo
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_passkeys_teto:' || NEW.user_id::text, 0));
  IF (SELECT count(*) FROM public.user_passkeys WHERE user_id = NEW.user_id) >= 10 THEN
    RAISE EXCEPTION 'brizu_passkeys_teto: a conta já tem 10 passkeys'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
COMMENT ON FUNCTION private.brizu_passkeys_teto() IS
  'Gatilho de public.user_passkeys: no máximo 10 passkeys por conta, com trava por conta (R111, 20261124002500).';
ALTER FUNCTION private.brizu_passkeys_teto() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_passkeys_teto() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS brizu_passkeys_teto ON public.user_passkeys;
CREATE TRIGGER brizu_passkeys_teto
  BEFORE INSERT ON public.user_passkeys
  FOR EACH ROW EXECUTE FUNCTION private.brizu_passkeys_teto();

CREATE OR REPLACE FUNCTION public.brizu_passkey_conta_por_email(p_email text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT u.id
    FROM auth.users AS u
   WHERE u.email = lower(btrim(p_email))
     AND u.is_sso_user = false
     AND u.deleted_at IS NULL
   LIMIT 1
$$;
COMMENT ON FUNCTION public.brizu_passkey_conta_por_email(text) IS
  'Id da conta (não SSO, não apagada) com este e-mail, ou NULL. Só o servidor executa: o início do login por passkey prende o desafio à conta sem varrer o Auth (R111, 20261124002500).';
ALTER FUNCTION public.brizu_passkey_conta_por_email(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_passkey_conta_por_email(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_passkey_conta_por_email(text) TO service_role;

-- Desafios vencidos: o início do login (anônimo) apaga os vencidos antes de
-- gravar o seu (achado MÉDIO do Codex, rodada 12: tentativas abandonadas
-- acumulavam para sempre). O índice deixa essa limpeza barata.
CREATE INDEX IF NOT EXISTS idx_passkey_challenges_expires_at
  ON public.passkey_challenges USING btree (expires_at);

COMMENT ON TABLE public.user_passkeys IS
  'Passkeys (WebAuthn) das contas. Só o servidor (service_role) lê e grava: o navegador não tem grant nem política (R111, 20261124002500).';

-- conferência: navegador sem nenhum privilégio, servidor com os quatro
DO $$
DECLARE
  _papel text;
  _priv text;
BEGIN
  FOREACH _papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH _priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
      IF has_table_privilege(_papel, 'public.user_passkeys', _priv) THEN
        RAISE EXCEPTION 'brizu_passkeys_so_servidor: % ainda tem % em public.user_passkeys', _papel, _priv;
      END IF;
      IF has_table_privilege(_papel, 'public.passkey_challenges', _priv) THEN
        RAISE EXCEPTION 'brizu_passkeys_so_servidor: % tem % em public.passkey_challenges', _papel, _priv;
      END IF;
    END LOOP;
  END LOOP;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.passkey_challenges'::regclass)
     OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'passkey_challenges') THEN
    RAISE EXCEPTION 'brizu_passkeys_so_servidor: public.passkey_challenges sem RLS ou com política';
  END IF;
  FOREACH _priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
    IF NOT has_table_privilege('service_role', 'public.user_passkeys', _priv) THEN
      RAISE EXCEPTION 'brizu_passkeys_so_servidor: service_role perdeu % em public.user_passkeys', _priv;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'user_passkeys') THEN
    RAISE EXCEPTION 'brizu_passkeys_so_servidor: ainda há política em public.user_passkeys';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'public.user_passkeys'::regclass
                    AND tgname = 'brizu_passkeys_teto' AND tgenabled <> 'D') THEN
    RAISE EXCEPTION 'brizu_passkeys_so_servidor: gatilho do teto ausente';
  END IF;
  IF has_function_privilege('anon', 'public.brizu_passkey_conta_por_email(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_passkey_conta_por_email(text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_passkey_conta_por_email(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'brizu_passkeys_so_servidor: EXECUTE errado em brizu_passkey_conta_por_email';
  END IF;
END $$;

COMMIT;
