-- R094 (fatia 2): o Realtime para de entregar ao token de uma sessão apagada.
--
-- O app ouve mudanças do banco (postgres_changes). O Realtime confere o JWT só ao
-- entrar no canal e guarda cada inscrição em realtime.subscription, com os claims
-- do token; o realtime.apply_rls percorre essas linhas a cada mudança. Por isso
-- "sair" ou o desarme não cortavam um aparelho já inscrito até o JWT expirar.
-- Aqui, sem custo por mensagem:
--   1. gatilho AFTER DELETE em auth.sessions (por instrução, para o "sair de
--      todos" e a exclusão da conta): apaga as inscrições com o session_id das
--      sessões apagadas. A entrega para na hora.
--      NUNCA impede um logout: SECURITY DEFINER com search_path vazio, prazo de
--      trava curto (lock_timeout), e qualquer erro (tabela ausente, travada, sem
--      permissão) vira só um aviso.
--   2. gatilho BEFORE INSERT em realtime.subscription: recusa a inscrição de um
--      token cuja sessão já não existe (o token antigo não se reinscreve). A
--      regra é a mesma do PostgREST: public.brizu_sessao_viva() da 2830, lida
--      com os claims da própria inscrição. A sessão fica travada (FOR KEY SHARE,
--      que pede UPDATE em auth.sessions) até a inscrição confirmar: sem isso, um
--      logout no meio não veria a inscrição ainda não confirmada.
--
-- auth e realtime são esquemas gerenciados pelo Supabase: antes de criar, a
-- migração confere as permissões; sem elas, avisa e segue (como a 2830), e o
-- pré-voo (passo 33) diz se os gatilhos existem. realtime.subscription só existe
-- depois que o serviço Realtime sobe (o CI e um banco novo não a têm): sem ela,
-- a migração liga só o gatilho 1, que não faz nada enquanto a tabela faltar, e
-- avisa por NOTICE. Com o Realtime no ar, ou depois de uma atualização do
-- Supabase que recrie a tabela sem o gatilho 2, o pré-voo pega isso e
-- private.brizu_realtime_ligar_gatilhos() religa (roteiro de deploy, 1.29).
-- Rollback: docs/deploy/rollback/20261124003085-desfaz-realtime-barra-sessao.sql.

BEGIN;

CREATE OR REPLACE FUNCTION private.brizu_realtime_tira_sessoes_apagadas()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '200ms'
AS $fn$
BEGIN
  IF to_regclass('realtime.subscription') IS NULL THEN
    RETURN NULL;
  END IF;
  BEGIN
    DELETE FROM realtime.subscription AS s
     USING apagadas AS a
     WHERE s.claims ->> 'session_id' = a.id::text;
  EXCEPTION WHEN OTHERS OR query_canceled THEN
    -- o logout segue (também se o statement_timeout da conexão vencer aqui): o
    -- aparelho só perde a entrega quando o JWT expira
    RAISE WARNING 'brizu: inscrições do Realtime da sessão apagada ficaram (%)', SQLSTATE;
  END;
  RETURN NULL;
END;
$fn$;

CREATE OR REPLACE FUNCTION private.brizu_realtime_recusa_sessao_apagada()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '2s'
AS $fn$
DECLARE
  _antes text := current_setting('request.jwt.claims', true);
  _viva boolean;
BEGIN
  -- sem a regra da 2830 (desfeita por engano), o Realtime segue como antes em
  -- vez de recusar toda inscrição
  IF to_regprocedure('public.brizu_sessao_viva()') IS NULL THEN
    RETURN NEW;
  END IF;
  -- a mesma regra do PostgREST, com os claims desta inscrição; o valor anterior
  -- volta antes de sair, para não mudar nada no resto da transação do Realtime
  PERFORM pg_catalog.set_config('request.jwt.claims', coalesce(NEW.claims::text, ''), true);
  _viva := public.brizu_sessao_viva();
  PERFORM pg_catalog.set_config('request.jwt.claims', coalesce(_antes, ''), true);
  -- corrida com o logout: a sessão fica travada (FOR KEY SHARE) até esta inscrição
  -- confirmar. Um logout que chegue no meio espera e, depois, o gatilho dele vê e
  -- apaga a inscrição; um logout já em curso faz esta esperar e não achar a sessão.
  -- (o session_id é uuid aqui: brizu_sessao_viva recusa o que não é)
  IF _viva AND NEW.claims ->> 'session_id' IS NOT NULL
     AND coalesce(NEW.claims ->> 'role', '') NOT IN ('anon', 'service_role') THEN
    PERFORM 1 FROM auth.sessions
     WHERE id = (NEW.claims ->> 'session_id')::uuid
       FOR KEY SHARE;
    _viva := FOUND;
  END IF;
  IF NOT _viva THEN
    RAISE EXCEPTION USING ERRCODE = 'insufficient_privilege', MESSAGE = 'sessao_encerrada';
  END IF;
  RETURN NEW;
END;
$fn$;

-- só os gatilhos chamam as duas
REVOKE ALL ON FUNCTION private.brizu_realtime_tira_sessoes_apagadas() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_realtime_recusa_sessao_apagada() FROM PUBLIC, anon, authenticated, service_role;

-- liga (ou religa) os dois gatilhos, conferindo antes as permissões; sem elas,
-- avisa e segue. Idempotente: depois de uma atualização do Supabase que recriou
-- realtime.subscription, `select private.brizu_realtime_ligar_gatilhos();`
-- (roteiro de deploy, 1.29). Devolve quantos gatilhos ficaram ligados (0 a 2).
CREATE OR REPLACE FUNCTION private.brizu_realtime_ligar_gatilhos()
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
DECLARE
  _ligados integer := 0;
  -- quem roda o código dos gatilhos (SECURITY DEFINER): o dono das funções, que
  -- pode não ser quem chama esta
  _dono_logout oid := (SELECT proowner FROM pg_catalog.pg_proc
                        WHERE oid = 'private.brizu_realtime_tira_sessoes_apagadas()'::regprocedure);
  _dono_inscricao oid := (SELECT proowner FROM pg_catalog.pg_proc
                           WHERE oid = 'private.brizu_realtime_recusa_sessao_apagada()'::regprocedure);
  -- com RLS ligada (auth.sessions tem, sem política), o dono só enxerga as linhas
  -- se passar por ela: superusuário, BYPASSRLS (o postgres do Supabase) ou dono
  -- da tabela sem FORCE. Nulo sem a tabela
  _rls_sessoes boolean := (SELECT NOT c.relrowsecurity OR r.rolsuper OR r.rolbypassrls
                                  OR (c.relowner = r.oid AND NOT c.relforcerowsecurity)
                             FROM pg_catalog.pg_class c, pg_catalog.pg_roles r
                            WHERE c.oid = to_regclass('auth.sessions') AND r.oid = _dono_inscricao);
  _rls_inscricoes boolean := (SELECT NOT c.relrowsecurity OR r.rolsuper OR r.rolbypassrls
                                     OR (c.relowner = r.oid AND NOT c.relforcerowsecurity)
                                FROM pg_catalog.pg_class c, pg_catalog.pg_roles r
                               WHERE c.oid = to_regclass('realtime.subscription') AND r.oid = _dono_logout);
BEGIN
  IF to_regclass('auth.sessions') IS NULL
     OR NOT has_table_privilege(current_user, 'auth.sessions', 'TRIGGER') THEN
    RAISE WARNING 'brizu: sem permissão para o gatilho em auth.sessions; o Realtime segue entregando à sessão apagada até o JWT expirar (roteiro de deploy, 1.29)';
  ELSIF to_regclass('realtime.subscription') IS NOT NULL
        AND (NOT has_table_privilege(_dono_logout, 'realtime.subscription', 'DELETE')
             -- o DELETE ... WHERE s.claims lê a coluna: pede SELECT nela (na
             -- tabela ou só na coluna)
             OR NOT has_column_privilege(_dono_logout, 'realtime.subscription', 'claims', 'SELECT')
             OR NOT coalesce(_rls_inscricoes, false)) THEN
    RAISE WARNING 'brizu: o dono do gatilho sem DELETE ou SELECT em realtime.subscription, ou barrado pela RLS dela; gatilho em auth.sessions não criado (roteiro de deploy, 1.29)';
    BEGIN
      DROP TRIGGER IF EXISTS brizu_realtime_tira_sessoes_apagadas ON auth.sessions;
    EXCEPTION WHEN insufficient_privilege THEN
      -- o logout não quebra (a função engole o erro), mas o gatilho fica
      RAISE WARNING 'brizu: sem posse de auth.sessions, o gatilho do logout antigo continua ligado; remova-o com o dono da tabela (roteiro de deploy, 1.29)';
    END;
  ELSE
    -- sem a tabela (o Realtime ainda não subiu, ou o CI) o gatilho fica ligado e
    -- a função dele não faz nada até a tabela existir
    IF to_regclass('realtime.subscription') IS NULL THEN
      RAISE NOTICE 'brizu: realtime.subscription ainda não existe; o gatilho do logout fica ligado e o da inscrição espera o Realtime (roteiro de deploy, 1.29)';
    END IF;
    BEGIN
      DROP TRIGGER IF EXISTS brizu_realtime_tira_sessoes_apagadas ON auth.sessions;
      CREATE TRIGGER brizu_realtime_tira_sessoes_apagadas
        AFTER DELETE ON auth.sessions
        REFERENCING OLD TABLE AS apagadas
        FOR EACH STATEMENT
        EXECUTE FUNCTION private.brizu_realtime_tira_sessoes_apagadas();
      _ligados := _ligados + 1;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE WARNING 'brizu: o banco recusou o gatilho em auth.sessions (roteiro de deploy, 1.29)';
    END;
  END IF;

  -- sem estes privilégios do dono, o gatilho recusaria TODA inscrição: não liga
  IF to_regclass('realtime.subscription') IS NULL THEN
    NULL;  -- já avisado acima; religar depois que o Realtime criar a tabela
  ELSIF NOT has_table_privilege(current_user, 'realtime.subscription', 'TRIGGER')
     OR NOT has_table_privilege(_dono_inscricao, 'auth.sessions', 'UPDATE')
     -- o SELECT ... FOR KEY SHARE lê auth.sessions.id: pede SELECT nela além do UPDATE
     OR NOT has_column_privilege(_dono_inscricao, 'auth.sessions', 'id', 'SELECT')
     -- barrado pela RLS, o FOR KEY SHARE não acha a sessão e recusaria TODA inscrição
     OR NOT coalesce(_rls_sessoes, false)
     OR to_regprocedure('public.brizu_sessao_viva()') IS NULL
     OR NOT has_function_privilege(_dono_inscricao, 'public.brizu_sessao_viva()', 'EXECUTE') THEN
    RAISE WARNING 'brizu: sem permissão para o gatilho em realtime.subscription, ou o dono do gatilho sem UPDATE ou SELECT em auth.sessions (ou barrado pela RLS dela) ou sem EXECUTE em brizu_sessao_viva; o token antigo ainda se inscreve até expirar (roteiro de deploy, 1.29)';
    -- um gatilho ligado antes, agora sem os privilégios, sai (fica como antes do R094)
    BEGIN
      DROP TRIGGER IF EXISTS brizu_realtime_recusa_sessao_apagada ON realtime.subscription;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE WARNING 'brizu: sem posse de realtime.subscription, o gatilho da inscrição antigo CONTINUA ligado e pode recusar inscrições válidas; remova-o já com o dono da tabela (roteiro de deploy, 1.29)';
    END;
  ELSE
    BEGIN
      DROP TRIGGER IF EXISTS brizu_realtime_recusa_sessao_apagada ON realtime.subscription;
      CREATE TRIGGER brizu_realtime_recusa_sessao_apagada
        BEFORE INSERT ON realtime.subscription
        FOR EACH ROW
        EXECUTE FUNCTION private.brizu_realtime_recusa_sessao_apagada();
      _ligados := _ligados + 1;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE WARNING 'brizu: o banco recusou o gatilho em realtime.subscription (roteiro de deploy, 1.29)';
    END;
  END IF;
  RETURN _ligados;
END;
$fn$;

REVOKE ALL ON FUNCTION private.brizu_realtime_ligar_gatilhos() FROM PUBLIC, anon, authenticated, service_role;

SELECT private.brizu_realtime_ligar_gatilhos();

COMMIT;
