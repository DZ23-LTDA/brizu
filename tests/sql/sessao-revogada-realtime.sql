-- R094 (20261124003085): o Realtime para de entregar à sessão apagada.
--   - inscrição de token com sessão viva, sem session_id ou de visitante entra;
--     a de sessão apagada, vencida ou de outra pessoa é recusada; o claim da
--     transação volta ao que era depois da inscrição;
--   - apagar a sessão ("sair") apaga as inscrições dela, e o realtime.apply_rls
--     (o que o list_changes roda para cada mudança) deixa de entregar a ela; a
--     inscrição de outra sessão segue recebendo;
--   - "sair de todos" (várias sessões numa instrução) apaga todas;
--   - o logout NUNCA falha por causa do Realtime: sem realtime.subscription ou
--     sem permissão nela, a sessão é apagada do mesmo jeito (a trava da tabela
--     fica em tests/sql/sessao-revogada-realtime-trava.sh).
-- Sem a tabela do Realtime (o banco descartável e o CI sobem sem ele): prova que
-- a migração deixou o gatilho do logout ligado e o logout funciona; depois cria,
-- só dentro da transação, uma realtime.subscription mínima (as colunas que os
-- gatilhos usam), religa e prova recusa e limpeza. O teste completo, com o
-- apply_rls, é o de tests/sql/sessao-revogada-realtime-trava.sh, que carrega a
-- tabela do Realtime v2.148.3 (tests/fixtures) e roda este arquivo de novo.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
SELECT (to_regclass('realtime.subscription') IS NULL) AS sem_realtime \gset
\if :sem_realtime
BEGIN;
DO $$
DECLARE
  _u uuid := gen_random_uuid();
  _s1 uuid := gen_random_uuid();
  _s2 uuid := gen_random_uuid();
  _s3 uuid := gen_random_uuid();
  _s4 uuid := gen_random_uuid();
  _n integer;
BEGIN
  -- 1) como o CI: o gatilho do logout ligado, o da inscrição sem tabela
  IF NOT EXISTS (SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'auth.sessions'::regclass AND NOT tgisinternal
                    AND tgname = 'brizu_realtime_tira_sessoes_apagadas' AND tgenabled <> 'D') THEN
    RAISE EXCEPTION 'FALHOU: sem realtime.subscription, a migração deveria ligar o gatilho do logout';
  END IF;
  _n := private.brizu_realtime_ligar_gatilhos();
  IF _n <> 1 THEN
    RAISE EXCEPTION 'FALHOU: sem realtime.subscription, religar deveria ligar 1 gatilho; ligou %', _n;
  END IF;
  INSERT INTO auth.users (id, instance_id, aud, role, email)
  VALUES (_u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          'mini.r094rt@prova.invalid');
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at)
  VALUES (_s1, _u, now(), now()), (_s2, _u, now(), now());
  DELETE FROM auth.sessions WHERE id = _s1;
  IF EXISTS (SELECT 1 FROM auth.sessions WHERE id = _s1) THEN
    RAISE EXCEPTION 'FALHOU: sem realtime.subscription, o logout não apagou a sessão';
  END IF;

  -- 2) com uma realtime.subscription mínima, só nesta transação
  CREATE SCHEMA IF NOT EXISTS realtime;
  CREATE TABLE realtime.subscription (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    subscription_id uuid NOT NULL,
    claims jsonb NOT NULL
  );
  -- o dono dos gatilhos apaga as inscrições (no Supabase ele tem esse direito)
  EXECUTE format('GRANT DELETE ON realtime.subscription TO %I',
                 (SELECT proowner::regrole::text FROM pg_proc
                   WHERE oid = 'private.brizu_realtime_tira_sessoes_apagadas()'::regprocedure));
  _n := private.brizu_realtime_ligar_gatilhos();
  IF _n <> 2 THEN
    RAISE EXCEPTION 'FALHOU: com a tabela mínima, religar deveria ligar 2 gatilhos; ligou %', _n;
  END IF;
  INSERT INTO realtime.subscription (subscription_id, claims)
  VALUES (gen_random_uuid(), jsonb_build_object('role', 'authenticated', 'sub', _u, 'session_id', _s2));
  BEGIN
    INSERT INTO realtime.subscription (subscription_id, claims)
    VALUES (gen_random_uuid(), jsonb_build_object('role', 'authenticated', 'sub', _u, 'session_id', _s1));
    RAISE EXCEPTION 'FALHOU: a tabela mínima aceitou a inscrição da sessão apagada';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  DELETE FROM auth.sessions WHERE id = _s2;
  IF EXISTS (SELECT 1 FROM realtime.subscription WHERE claims ->> 'session_id' = _s2::text) THEN
    RAISE EXCEPTION 'FALHOU: com a tabela mínima, o logout deixou a inscrição';
  END IF;

  -- 2b) banir (R64-A, 20261124003320): tira as inscrições da conta, inclusive a que não tem sessão, e
  --     só as dela. ATAQUE: o Realtime recusa a remoção; a resposta tem de ser "ficou", nunca "saiu tudo",
  --     e chamar de novo termina o serviço
  INSERT INTO realtime.subscription (subscription_id, claims)
  VALUES (gen_random_uuid(), jsonb_build_object('role', 'authenticated', 'sub', _u)),
         (gen_random_uuid(), jsonb_build_object('role', 'authenticated', 'sub', _s4));
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at) VALUES (_s3, _u, now(), now());
  CREATE FUNCTION pg_temp.recusa() RETURNS trigger LANGUAGE plpgsql AS
    $r$ BEGIN RAISE EXCEPTION 'tabela do Realtime ocupada'; END $r$;
  CREATE TRIGGER prova_recusa BEFORE DELETE ON realtime.subscription
    FOR EACH ROW EXECUTE FUNCTION pg_temp.recusa();
  EXECUTE format('GRANT SELECT ON realtime.subscription TO %I', (SELECT proowner::regrole::text FROM pg_proc
    WHERE oid = 'public.brizu_encerrar_sessoes(uuid)'::regprocedure));
  IF public.brizu_encerrar_sessoes(_u) IS NOT FALSE THEN
    RAISE EXCEPTION 'FALHOU: a inscrição ficou e a rotina disse que saiu tudo';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.sessions s WHERE s.user_id = _u) THEN
    RAISE EXCEPTION 'FALHOU: a falha do Realtime segurou a sessão de quem foi banido';
  END IF;
  DROP TRIGGER prova_recusa ON realtime.subscription;
  IF public.brizu_encerrar_sessoes(_u) IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: a segunda chamada deveria responder que saiu tudo';
  END IF;
  -- em comando separado: no mesmo comando, a leitura não veria o que a rotina acabou de apagar
  IF EXISTS (SELECT 1 FROM realtime.subscription i WHERE i.claims ->> 'sub' = _u::text) THEN
    RAISE EXCEPTION 'FALHOU: a segunda chamada deveria tirar a inscrição que ficou';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM realtime.subscription i WHERE i.claims ->> 'sub' = _s4::text) THEN
    RAISE EXCEPTION 'FALHOU: tirou a inscrição de outra pessoa';
  END IF;
  -- e o contrário: a sessão que não sai não impede a inscrição de sair, e a resposta é "ficou"
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at) VALUES (_s3, _u, now(), now());
  INSERT INTO realtime.subscription (subscription_id, claims)
  VALUES (gen_random_uuid(), jsonb_build_object('role', 'authenticated', 'sub', _u, 'session_id', _s3));
  CREATE TRIGGER prova_recusa BEFORE DELETE ON auth.sessions
    FOR EACH ROW EXECUTE FUNCTION pg_temp.recusa();
  IF public.brizu_encerrar_sessoes(_u) IS NOT FALSE THEN
    RAISE EXCEPTION 'FALHOU: a sessão ficou e a rotina disse que saiu tudo';
  END IF;
  IF EXISTS (SELECT 1 FROM realtime.subscription i WHERE i.claims ->> 'sub' = _u::text) THEN
    RAISE EXCEPTION 'FALHOU: a sessão que não saiu segurou a inscrição do Realtime';
  END IF;
  DROP TRIGGER prova_recusa ON auth.sessions;
  DELETE FROM auth.sessions WHERE id = _s3;
  DELETE FROM realtime.subscription;

  -- 3) as guardas de SELECT e de RLS, com um dono de teste fora de
  --    pg_read_all_data (o postgres é membro dele no Supabase, então REVOKE não
  --    tira o SELECT). Cada passo muda uma só coisa, para cada guarda ser vista:
  --    sem SELECT nas colunas lidas nenhum liga; SELECT só em claims liga o do
  --    logout; SELECT só em auth.sessions.id liga o da inscrição; sem BYPASSRLS
  --    (a RLS de auth.sessions esconderia a sessão e recusaria toda inscrição) o
  --    da inscrição sai; de volta, os dois ligam e funcionam
  CREATE ROLE r094_dono_teste NOLOGIN BYPASSRLS;
  ALTER FUNCTION private.brizu_realtime_tira_sessoes_apagadas() OWNER TO r094_dono_teste;
  ALTER FUNCTION private.brizu_realtime_recusa_sessao_apagada() OWNER TO r094_dono_teste;
  GRANT USAGE ON SCHEMA auth, realtime, public, private TO r094_dono_teste;
  GRANT DELETE ON realtime.subscription TO r094_dono_teste;
  GRANT UPDATE ON auth.sessions TO r094_dono_teste;
  GRANT EXECUTE ON FUNCTION public.brizu_sessao_viva() TO r094_dono_teste;
  _n := private.brizu_realtime_ligar_gatilhos();
  IF _n <> 0 OR EXISTS (SELECT 1 FROM pg_trigger
                         WHERE tgname IN ('brizu_realtime_tira_sessoes_apagadas',
                                          'brizu_realtime_recusa_sessao_apagada')) THEN
    RAISE EXCEPTION 'FALHOU: dono sem SELECT nas colunas lidas, nenhum gatilho deveria ligar; ligou %', _n;
  END IF;
  GRANT SELECT (claims) ON realtime.subscription TO r094_dono_teste;
  _n := private.brizu_realtime_ligar_gatilhos();
  IF _n <> 1 OR NOT EXISTS (SELECT 1 FROM pg_trigger
                             WHERE tgrelid = 'auth.sessions'::regclass
                               AND tgname = 'brizu_realtime_tira_sessoes_apagadas') THEN
    RAISE EXCEPTION 'FALHOU: com SELECT só em claims, esperado só o gatilho do logout (1); veio %', _n;
  END IF;
  GRANT SELECT (id) ON auth.sessions TO r094_dono_teste;
  _n := private.brizu_realtime_ligar_gatilhos();
  IF _n <> 2 THEN
    RAISE EXCEPTION 'FALHOU: com SELECT só nas colunas lidas, os dois gatilhos deveriam ligar; ligou %', _n;
  END IF;
  ALTER ROLE r094_dono_teste NOBYPASSRLS;
  _n := private.brizu_realtime_ligar_gatilhos();
  IF _n <> 1 OR EXISTS (SELECT 1 FROM pg_trigger
                         WHERE tgrelid = 'realtime.subscription'::regclass
                           AND tgname = 'brizu_realtime_recusa_sessao_apagada') THEN
    RAISE EXCEPTION 'FALHOU: dono barrado pela RLS de auth.sessions, o gatilho da inscrição deveria sair; veio %', _n;
  END IF;
  -- e com RLS na tabela das inscrições, o DELETE do logout não as veria: sai também
  ALTER TABLE realtime.subscription ENABLE ROW LEVEL SECURITY;
  _n := private.brizu_realtime_ligar_gatilhos();
  IF _n <> 0 THEN
    RAISE EXCEPTION 'FALHOU: dono barrado pela RLS de realtime.subscription, o gatilho do logout deveria sair; veio %', _n;
  END IF;
  ALTER TABLE realtime.subscription DISABLE ROW LEVEL SECURITY;
  ALTER ROLE r094_dono_teste BYPASSRLS;
  _n := private.brizu_realtime_ligar_gatilhos();
  IF _n <> 2 THEN
    RAISE EXCEPTION 'FALHOU: com BYPASSRLS de volta, os dois gatilhos deveriam ligar; ligou %', _n;
  END IF;
  -- e eles funcionam com esses privilégios (o do logout engole erro: a prova é
  -- a inscrição sumir)
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at)
  VALUES (_s3, _u, now(), now()), (_s4, _u, now(), now());
  INSERT INTO realtime.subscription (subscription_id, claims)
  VALUES (gen_random_uuid(), jsonb_build_object('role', 'authenticated', 'sub', _u, 'session_id', _s3));
  DELETE FROM auth.sessions WHERE id = _s4;
  BEGIN
    INSERT INTO realtime.subscription (subscription_id, claims)
    VALUES (gen_random_uuid(), jsonb_build_object('role', 'authenticated', 'sub', _u, 'session_id', _s4));
    RAISE EXCEPTION 'FALHOU: com SELECT por coluna, a inscrição da sessão apagada entrou';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  DELETE FROM auth.sessions WHERE id = _s3;
  IF EXISTS (SELECT 1 FROM realtime.subscription WHERE claims ->> 'session_id' = _s3::text) THEN
    RAISE EXCEPTION 'FALHOU: com SELECT por coluna, o logout deixou a inscrição';
  END IF;

  -- 4) quem chama o religar sem posse das tabelas não consegue tirar o gatilho
  --    antigo: a função não quebra, devolve 0 e avisa que ele CONTINUA ligado (o
  --    passo 33 mostra gatilho_inscricao = 1, e o roteiro manda remover)
  CREATE ROLE r094_operador_teste NOLOGIN;
  GRANT USAGE ON SCHEMA auth, realtime, public, private TO r094_operador_teste;
  GRANT EXECUTE ON FUNCTION private.brizu_realtime_ligar_gatilhos() TO r094_operador_teste;
  SET LOCAL ROLE r094_operador_teste;
  _n := private.brizu_realtime_ligar_gatilhos();
  RESET ROLE;
  IF _n <> 0 OR NOT EXISTS (SELECT 1 FROM pg_trigger
                             WHERE tgrelid = 'realtime.subscription'::regclass
                               AND tgname = 'brizu_realtime_recusa_sessao_apagada') THEN
    RAISE EXCEPTION 'FALHOU: sem posse, esperado 0 e o gatilho antigo ainda lá (avisado); veio %', _n;
  END IF;
  RAISE NOTICE 'OK: sem realtime.subscription o logout funciona e o gatilho dele fica ligado; com a tabela mínima, recusa e limpeza; guardas de SELECT por coluna e de RLS do dono';
END $$;
ROLLBACK;
\quit
\endif
BEGIN;

DO $$
BEGIN
  IF (SELECT count(*) FROM pg_trigger t
       WHERE NOT t.tgisinternal AND t.tgenabled <> 'D'
         AND ((t.tgrelid = 'auth.sessions'::regclass
               AND t.tgname = 'brizu_realtime_tira_sessoes_apagadas')
           OR (t.tgrelid = 'realtime.subscription'::regclass
               AND t.tgname = 'brizu_realtime_recusa_sessao_apagada'))) <> 2 THEN
    RAISE EXCEPTION 'FALHOU: os dois gatilhos de sessão apagada não estão ligados';
  END IF;
  -- prazo de trava curto e search_path vazio: o logout não espera o Realtime
  IF NOT EXISTS (SELECT 1 FROM pg_proc
                  WHERE oid = 'private.brizu_realtime_tira_sessoes_apagadas()'::regprocedure
                    AND prosecdef
                    AND proconfig @> ARRAY['search_path=""', 'lock_timeout=200ms']) THEN
    RAISE EXCEPTION 'FALHOU: o gatilho do logout sem SECURITY DEFINER, search_path vazio ou lock_timeout';
  END IF;
END $$;

CREATE TEMP TABLE r094 (chave text PRIMARY KEY, id uuid DEFAULT gen_random_uuid());
INSERT INTO r094 (chave)
VALUES ('pessoa'), ('outra'), ('viva'), ('viva2'), ('vencida'), ('da_outra'), ('i_viva'), ('i_outra');
INSERT INTO auth.users (id, instance_id, aud, role, email)
SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       chave || '.r094rt@prova.invalid'
  FROM r094 WHERE chave IN ('pessoa', 'outra');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, not_after)
SELECT s.id, p.id, now(), now(), CASE s.chave WHEN 'vencida' THEN now() - interval '1 second' END
  FROM r094 s JOIN r094 p ON p.chave = CASE s.chave WHEN 'da_outra' THEN 'outra' ELSE 'pessoa' END
 WHERE s.chave IN ('viva', 'viva2', 'vencida', 'da_outra');

-- uma tabela só desta prova, sem RLS, que authenticated lê: o que corta a
-- entrega é a inscrição sumir
CREATE TABLE public.r094_prova_realtime (id int PRIMARY KEY, v text);
GRANT SELECT ON public.r094_prova_realtime TO authenticated, anon;

CREATE FUNCTION pg_temp.id(_c text) RETURNS uuid LANGUAGE sql AS
  'SELECT id FROM r094 WHERE chave = _c';
CREATE FUNCTION pg_temp.claims(_sessao text, _sub uuid) RETURNS jsonb LANGUAGE sql AS
  $f$ SELECT jsonb_build_object('role', 'authenticated', 'sub', _sub, 'session_id', _sessao) $f$;

-- inscreve como o Realtime faz; devolve 'entrou' ou 'recusada'
CREATE FUNCTION pg_temp.inscrever(_inscricao uuid, _claims jsonb) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  INSERT INTO realtime.subscription (subscription_id, entity, claims)
  VALUES (_inscricao, 'public.r094_prova_realtime'::regclass, _claims);
  RETURN 'entrou';
EXCEPTION WHEN insufficient_privilege THEN
  RETURN 'recusada';
END $f$;

CREATE FUNCTION pg_temp.confere(_nome text, _claims jsonb, _quer text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE _r text := pg_temp.inscrever(gen_random_uuid(), _claims);
BEGIN
  IF _r IS DISTINCT FROM _quer THEN
    RAISE EXCEPTION 'FALHOU: % deveria ter %, teve %', _nome, _quer, _r;
  END IF;
END $f$;

-- as inscrições que o apply_rls entrega para uma linha nova da tabela da prova
CREATE FUNCTION pg_temp.entregues() RETURNS uuid[] LANGUAGE sql AS $f$
  SELECT coalesce(array_agg(DISTINCT u), '{}')
    FROM realtime.apply_rls(jsonb_build_object(
           'action', 'I', 'schema', 'public', 'table', 'r094_prova_realtime',
           'columns', jsonb_build_array(
             jsonb_build_object('name', 'id', 'type', 'int4', 'typeoid', 23, 'value', 1),
             jsonb_build_object('name', 'v', 'type', 'text', 'typeoid', 25, 'value', 'x')),
           'pk', jsonb_build_array(jsonb_build_object('name', 'id', 'type', 'int4', 'typeoid', 23)))) w,
         unnest(w.subscription_ids) u
$f$;

DO $$
DECLARE
  p uuid := pg_temp.id('pessoa');
BEGIN
  PERFORM pg_temp.confere('sessão viva', pg_temp.claims(pg_temp.id('viva')::text, p), 'entrou');
  PERFORM pg_temp.confere('token sem session_id',
    jsonb_build_object('role', 'authenticated', 'sub', p), 'entrou');
  PERFORM pg_temp.confere('visitante', jsonb_build_object('role', 'anon'), 'entrou');
  PERFORM pg_temp.confere('session_id nulo (como sem session_id)',
    jsonb_build_object('role', 'authenticated', 'sub', p, 'session_id', null), 'entrou');
  PERFORM pg_temp.confere('sessão que não existe', pg_temp.claims(gen_random_uuid()::text, p), 'recusada');
  PERFORM pg_temp.confere('sessão vencida (not_after)',
    pg_temp.claims(pg_temp.id('vencida')::text, p), 'recusada');
  PERFORM pg_temp.confere('sessão de outra pessoa',
    pg_temp.claims(pg_temp.id('da_outra')::text, p), 'recusada');
  PERFORM pg_temp.confere('session_id que não é uuid', pg_temp.claims('x', p), 'recusada');

  -- o claim da transação volta ao que era (o Realtime segue com o dele)
  PERFORM set_config('request.jwt.claims', '{"role":"marca-r094"}', true);
  PERFORM pg_temp.confere('sessão viva de novo', pg_temp.claims(pg_temp.id('viva')::text, p), 'entrou');
  IF current_setting('request.jwt.claims', true) IS DISTINCT FROM '{"role":"marca-r094"}' THEN
    RAISE EXCEPTION 'FALHOU: a inscrição mudou o request.jwt.claims da transação';
  END IF;
  PERFORM set_config('request.jwt.claims', '', true);
END $$;

-- "sair": a inscrição da sessão apagada some e deixa de receber; a de outra sessão segue
DO $$
DECLARE
  p uuid := pg_temp.id('pessoa');
  _e uuid[];
BEGIN
  PERFORM pg_temp.inscrever(pg_temp.id('i_viva'), pg_temp.claims(pg_temp.id('viva')::text, p));
  PERFORM pg_temp.inscrever(pg_temp.id('i_outra'),
    pg_temp.claims(pg_temp.id('da_outra')::text, pg_temp.id('outra')));
  _e := pg_temp.entregues();
  IF NOT (_e @> ARRAY[pg_temp.id('i_viva'), pg_temp.id('i_outra')]) THEN
    RAISE EXCEPTION 'FALHOU: antes de sair, as duas inscrições deveriam receber (%)', _e;
  END IF;

  DELETE FROM auth.sessions WHERE id = pg_temp.id('viva');

  IF EXISTS (SELECT 1 FROM realtime.subscription WHERE claims ->> 'session_id' = pg_temp.id('viva')::text) THEN
    RAISE EXCEPTION 'FALHOU: sobrou inscrição da sessão apagada';
  END IF;
  _e := pg_temp.entregues();
  IF pg_temp.id('i_viva') = ANY (_e) THEN
    RAISE EXCEPTION 'FALHOU: a sessão apagada ainda recebe a mudança';
  END IF;
  IF NOT (pg_temp.id('i_outra') = ANY (_e)) THEN
    RAISE EXCEPTION 'FALHOU: a inscrição de outra sessão parou de receber';
  END IF;

  -- e o token antigo não se reinscreve
  PERFORM pg_temp.confere('reinscrição depois de sair', pg_temp.claims(pg_temp.id('viva')::text, p), 'recusada');
END $$;

-- "sair de todos": várias sessões numa instrução
DO $$
DECLARE
  p uuid := pg_temp.id('pessoa');
BEGIN
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at) VALUES (pg_temp.id('viva'), p, now(), now());
  PERFORM pg_temp.inscrever(gen_random_uuid(), pg_temp.claims(pg_temp.id('viva')::text, p));
  PERFORM pg_temp.inscrever(gen_random_uuid(), pg_temp.claims(pg_temp.id('viva2')::text, p));
  DELETE FROM auth.sessions WHERE user_id = p;
  IF EXISTS (SELECT 1 FROM realtime.subscription
              WHERE claims ->> 'session_id' IN (pg_temp.id('viva')::text, pg_temp.id('viva2')::text)) THEN
    RAISE EXCEPTION 'FALHOU: "sair de todos" deixou inscrição';
  END IF;
END $$;

-- o logout não falha sem permissão em realtime.subscription (a inscrição fica,
-- até o JWT expirar, e o banco só avisa)
DO $$
DECLARE
  o uuid := pg_temp.id('outra');
BEGIN
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at) VALUES (pg_temp.id('viva2'), o, now(), now());
  PERFORM pg_temp.inscrever(gen_random_uuid(), pg_temp.claims(pg_temp.id('viva2')::text, o));
END $$;
REVOKE DELETE ON realtime.subscription FROM postgres;
DELETE FROM auth.sessions WHERE id = (SELECT id FROM r094 WHERE chave = 'viva2');
GRANT DELETE ON realtime.subscription TO postgres;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.sessions WHERE id = pg_temp.id('viva2')) THEN
    RAISE EXCEPTION 'FALHOU: sem permissão no Realtime, o logout não apagou a sessão';
  END IF;
  -- a inscrição ficou: prova que o caminho de erro rodou (e foi engolido)
  IF NOT EXISTS (SELECT 1 FROM realtime.subscription WHERE claims ->> 'session_id' = pg_temp.id('viva2')::text) THEN
    RAISE EXCEPTION 'FALHOU: o REVOKE não tirou a permissão; o caminho de erro do gatilho não foi provado';
  END IF;
  DELETE FROM realtime.subscription WHERE claims ->> 'session_id' = pg_temp.id('viva2')::text;
END $$;

-- nem sem a tabela do Realtime
ALTER TABLE realtime.subscription RENAME TO subscription_r094;
DELETE FROM auth.sessions WHERE id = (SELECT id FROM r094 WHERE chave = 'da_outra');
ALTER TABLE realtime.subscription_r094 RENAME TO subscription;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.sessions WHERE id = pg_temp.id('da_outra')) THEN
    RAISE EXCEPTION 'FALHOU: sem realtime.subscription, o logout não apagou a sessão';
  END IF;
END $$;

-- o dono do gatilho (postgres) sem EXECUTE em brizu_sessao_viva: hoje ele é o
-- dono dela e ainda herda de anon, authenticated e service_role, então a prova
-- tira os quatro. Religar NÃO liga o gatilho da inscrição e tira o que havia,
-- em vez de deixá-lo recusando toda inscrição
REVOKE EXECUTE ON FUNCTION public.brizu_sessao_viva() FROM postgres, anon, authenticated, service_role;
DO $$
DECLARE _n integer;
BEGIN
  _n := private.brizu_realtime_ligar_gatilhos();
  IF _n <> 1 OR EXISTS (SELECT 1 FROM pg_trigger
                         WHERE tgrelid = 'realtime.subscription'::regclass
                           AND tgname = 'brizu_realtime_recusa_sessao_apagada') THEN
    RAISE EXCEPTION 'FALHOU: sem EXECUTE do dono, esperado só o gatilho do logout (1) e o da inscrição fora; veio %', _n;
  END IF;
  IF pg_temp.inscrever(gen_random_uuid(), jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id('pessoa'),
       'session_id', gen_random_uuid())) <> 'entrou' THEN
    RAISE EXCEPTION 'FALHOU: sem o gatilho da inscrição, a inscrição deveria entrar (como antes do R094)';
  END IF;
  RAISE NOTICE 'OK: Realtime corta a sessão apagada; viva, visitante e logout sem Realtime passam';
END $$;

ROLLBACK;
