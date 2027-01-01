-- R64 (20261124003381): conta bloqueada ou excluída não usa o token que já tinha. A mesma
-- sessão, o mesmo token, passando pelos quatro caminhos que dependem de brizu_sessao_viva:
-- a função, o gancho da API, a política do Storage e o gatilho da inscrição no Realtime.
-- Não bloqueada, com bloqueio vencido e reativada passam, sem novo login; anon e
-- service_role seguem; falha de leitura é erro, nunca "pode entrar". A inscrição do Realtime
-- aberta antes do bloqueio continua lá: é o limite escrito no roteiro 1.81.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

CREATE TEMP TABLE r64 (chave text PRIMARY KEY, id uuid DEFAULT gen_random_uuid());
INSERT INTO r64 (chave) VALUES ('pessoa'), ('outra'), ('sessao'), ('sessao_outra');
GRANT SELECT ON r64 TO anon, authenticated, service_role;
INSERT INTO auth.users (id, instance_id, aud, role, email)
SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       chave || '.r64bloq@prova.invalid'
  FROM r64 WHERE chave IN ('pessoa', 'outra');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at)
SELECT s.id, p.id, now(), now()
  FROM r64 s JOIN r64 p ON p.chave = CASE s.chave WHEN 'sessao' THEN 'pessoa' ELSE 'outra' END
 WHERE s.chave IN ('sessao', 'sessao_outra');

-- um arquivo que as outras políticas deixam ler: quem barra é a restritiva da 3080
INSERT INTO storage.buckets (id, name, public) VALUES ('prova-r64-bloq', 'prova-r64-bloq', false);
INSERT INTO storage.objects (bucket_id, name) VALUES ('prova-r64-bloq', 'existente.txt');
CREATE POLICY "prova r64: tudo no bucket da prova" ON storage.objects
  FOR ALL TO authenticated USING (bucket_id = 'prova-r64-bloq') WITH CHECK (bucket_id = 'prova-r64-bloq');

-- o banco descartável e o CI sobem sem o Realtime: cria, só aqui, as colunas que os gatilhos usam
DO $$
BEGIN
  IF to_regclass('realtime.subscription') IS NULL THEN
    CREATE SCHEMA IF NOT EXISTS realtime;
    CREATE TABLE realtime.subscription (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      subscription_id uuid NOT NULL,
      entity regclass,
      claims jsonb NOT NULL
    );
    EXECUTE format('GRANT SELECT, DELETE ON realtime.subscription TO %I',
                   (SELECT proowner::regrole::text FROM pg_proc
                     WHERE oid = 'private.brizu_realtime_tira_sessoes_apagadas()'::regprocedure));
  END IF;
  IF private.brizu_realtime_ligar_gatilhos() <> 2 THEN
    RAISE EXCEPTION 'FALHOU: os dois gatilhos do Realtime deveriam ligar';
  END IF;
END $$;

CREATE FUNCTION pg_temp.id(_c text) RETURNS uuid LANGUAGE sql AS 'SELECT id FROM r64 WHERE chave = _c';
CREATE FUNCTION pg_temp.claims(_sessao uuid, _sub uuid) RETURNS jsonb LANGUAGE sql AS
  $f$ SELECT jsonb_build_object('role', 'authenticated', 'sub', _sub, 'session_id', _sessao) $f$;

-- 'viva:sim|nao api:passou|barrado arquivos:N realtime:entrou|recusada' para o papel e os claims
CREATE FUNCTION pg_temp.tenta(_papel text, _claims jsonb) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  _viva boolean;
  _api text := 'passou';
  _arquivos int;
  _realtime text := 'entrou';
BEGIN
  PERFORM set_config('request.jwt.claims', _claims::text, true);
  PERFORM set_config('request.jwt.claim.sub', coalesce(_claims ->> 'sub', ''), true);
  PERFORM set_config('request.jwt.claim.role', _papel, true);
  EXECUTE format('SET LOCAL ROLE %I', _papel);
  _viva := public.brizu_sessao_viva();
  BEGIN
    PERFORM public.brizu_barrar_sessao_revogada();
  EXCEPTION WHEN SQLSTATE 'PT401' THEN
    _api := 'barrado';
  END;
  SELECT count(*) INTO _arquivos FROM storage.objects WHERE bucket_id = 'prova-r64-bloq';
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  BEGIN
    INSERT INTO realtime.subscription (subscription_id, entity, claims)
    VALUES (gen_random_uuid(), 'public.shops'::regclass, _claims);
  EXCEPTION WHEN insufficient_privilege THEN
    _realtime := 'recusada';
  END;
  RETURN format('viva:%s api:%s arquivos:%s realtime:%s',
                CASE _viva WHEN true THEN 'sim' WHEN false THEN 'nao' END, _api, _arquivos, _realtime);
END $f$;

CREATE FUNCTION pg_temp.confere(_nome text, _papel text, _claims jsonb, _quer text)
RETURNS void LANGUAGE plpgsql AS $f$
DECLARE _r text := pg_temp.tenta(_papel, _claims);
BEGIN
  IF _r IS DISTINCT FROM _quer THEN
    RAISE EXCEPTION 'FALHOU: % deveria ter "%", teve "%"', _nome, _quer, _r;
  END IF;
END $f$;

DO $$
DECLARE
  p uuid := pg_temp.id('pessoa');
  token jsonb := pg_temp.claims(pg_temp.id('sessao'), pg_temp.id('pessoa'));
  da_outra jsonb := pg_temp.claims(pg_temp.id('sessao_outra'), pg_temp.id('outra'));
  passa constant text := 'viva:sim api:passou arquivos:1 realtime:entrou';
  barra constant text := 'viva:nao api:barrado arquivos:0 realtime:recusada';
  _abertas int;
BEGIN
  PERFORM pg_temp.confere('conta sem bloqueio', 'authenticated', token, passa);
  SELECT count(*) INTO _abertas FROM realtime.subscription
   WHERE claims ->> 'session_id' = pg_temp.id('sessao')::text;

  UPDATE auth.users SET banned_until = now() + interval '1 hour' WHERE id = p;
  PERFORM pg_temp.confere('ATAQUE: bloqueada com a sessão aberta', 'authenticated', token, barra);
  PERFORM pg_temp.confere('outra conta, enquanto a primeira está bloqueada', 'authenticated', da_outra, passa);
  -- limite conhecido: a inscrição de antes do bloqueio fica até o token expirar
  IF _abertas <> 1 OR (SELECT count(*) FROM realtime.subscription
                        WHERE claims ->> 'session_id' = pg_temp.id('sessao')::text) <> 1 THEN
    RAISE EXCEPTION 'FALHOU: a inscrição aberta antes do bloqueio mudou; reveja o limite do roteiro 1.81';
  END IF;

  UPDATE auth.users SET banned_until = now() - interval '1 second' WHERE id = p;
  PERFORM pg_temp.confere('bloqueio vencido', 'authenticated', token, passa);

  UPDATE auth.users SET banned_until = 'infinity' WHERE id = p;
  PERFORM pg_temp.confere('ATAQUE: bloqueio sem fim', 'authenticated', token, barra);
  UPDATE auth.users SET banned_until = NULL WHERE id = p;
  PERFORM pg_temp.confere('reativada, com a mesma sessão', 'authenticated', token, passa);

  UPDATE auth.users SET deleted_at = now() WHERE id = p;
  PERFORM pg_temp.confere('ATAQUE: conta excluída com a sessão aberta', 'authenticated', token, barra);
  UPDATE auth.users SET deleted_at = NULL WHERE id = p;
END $$;

-- anon e service_role passam sem consulta, mesmo com a sessão de uma conta bloqueada nos claims
DO $$
DECLARE _papel text;
BEGIN
  UPDATE auth.users SET banned_until = now() + interval '1 hour' WHERE id = pg_temp.id('pessoa');
  FOREACH _papel IN ARRAY ARRAY['anon', 'service_role'] LOOP
    PERFORM set_config('request.jwt.claims', jsonb_build_object('role', _papel, 'sub', pg_temp.id('pessoa'),
      'session_id', pg_temp.id('sessao'))::text, true);
    IF public.brizu_sessao_viva() IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'FALHOU: % deveria passar como antes', _papel;
    END IF;
  END LOOP;
END $$;

-- sem poder ler auth.users, a resposta é erro, nunca "pode entrar"
CREATE ROLE r64_dona_sem_leitura NOLOGIN BYPASSRLS;
GRANT USAGE ON SCHEMA auth, public TO r64_dona_sem_leitura;
GRANT CREATE ON SCHEMA public TO r64_dona_sem_leitura;
GRANT SELECT ON auth.sessions TO r64_dona_sem_leitura;
ALTER FUNCTION public.brizu_sessao_viva() OWNER TO r64_dona_sem_leitura;
DO $$
DECLARE _r boolean;
BEGIN
  PERFORM set_config('request.jwt.claims',
    pg_temp.claims(pg_temp.id('sessao_outra'), pg_temp.id('outra'))::text, true);
  BEGIN
    _r := public.brizu_sessao_viva();
    RAISE EXCEPTION 'FALHOU: sem ler auth.users, respondeu % em vez de erro', _r;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RAISE NOTICE 'OK: conta bloqueada ou excluída barrada na função, na API, no Storage e no Realtime';
END $$;

ROLLBACK;
