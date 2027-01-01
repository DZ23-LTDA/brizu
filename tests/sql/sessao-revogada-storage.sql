-- R094 (20261124003080): o Storage recusa o token de uma sessão apagada. Com os
-- claims aplicados como o storage-api faz (papel + request.jwt.claims), a sessão
-- viva lê, envia e altera arquivos; a apagada, a vencida, a de outra pessoa e a
-- que some depois do "sair" não veem nada nem gravam. Visitante segue lendo o
-- bucket público. Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco
-- local/de teste.
BEGIN;

DO $$
BEGIN
  IF (SELECT count(*) FROM pg_policies
       WHERE schemaname = 'storage' AND permissive = 'RESTRICTIVE'
         AND policyname IN ('Sessão encerrada não usa arquivos',
                            'Sessão encerrada não vê os buckets')) <> 2 THEN
    RAISE EXCEPTION 'FALHOU: as duas políticas restritivas de sessão encerrada não estão no Storage';
  END IF;
END $$;

CREATE TEMP TABLE r094 (chave text PRIMARY KEY, id uuid DEFAULT gen_random_uuid());
INSERT INTO r094 (chave) VALUES ('pessoa'), ('outra'), ('viva'), ('vencida');
GRANT SELECT ON r094 TO anon, authenticated;
INSERT INTO auth.users (id, instance_id, aud, role, email)
SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       chave || '.r094@prova.invalid'
  FROM r094 WHERE chave IN ('pessoa', 'outra');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, not_after)
SELECT s.id, p.id, now(), now(), CASE s.chave WHEN 'vencida' THEN now() - interval '1 second' END
  FROM r094 s, r094 p WHERE s.chave IN ('viva', 'vencida') AND p.chave = 'pessoa';

-- um bucket só desta prova, público, com uma política permissiva que deixa
-- authenticated fazer tudo nele: o que barrar é a restritiva desta migração
INSERT INTO storage.buckets (id, name, public) VALUES ('prova-r094', 'prova-r094', true);
INSERT INTO storage.objects (bucket_id, name) VALUES ('prova-r094', 'existente.txt');
CREATE POLICY "prova r094: tudo no bucket da prova" ON storage.objects
  FOR ALL TO authenticated USING (bucket_id = 'prova-r094') WITH CHECK (bucket_id = 'prova-r094');
CREATE POLICY "prova r094: vê o bucket da prova" ON storage.buckets
  FOR SELECT TO authenticated USING (id = 'prova-r094');
CREATE POLICY "prova r094: visitante lê o bucket público" ON storage.objects
  FOR SELECT TO anon USING (bucket_id = 'prova-r094');

CREATE FUNCTION pg_temp.id(_c text) RETURNS uuid LANGUAGE sql AS
  'SELECT id FROM r094 WHERE chave = _c';
CREATE FUNCTION pg_temp.claims(_sessao text, _sub uuid) RETURNS jsonb LANGUAGE sql AS
  $f$ SELECT jsonb_build_object('role', 'authenticated', 'sub', _sub, 'session_id', _sessao) $f$;

-- o que o storage-api faz em cada pedido: papel e claims da transação, depois a consulta
CREATE FUNCTION pg_temp.como(_papel text, _claims jsonb) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', _claims::text, true);
  PERFORM set_config('request.jwt.claim.sub', coalesce(_claims ->> 'sub', ''), true);
  PERFORM set_config('request.jwt.claim.role', _papel, true);
  EXECUTE format('SET LOCAL ROLE %I', _papel);
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(text, jsonb) TO anon, authenticated;

-- devolve 'le:N envia:sim|nao altera:N bucket:N' para o papel e os claims
CREATE FUNCTION pg_temp.tenta(_papel text, _claims jsonb) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  _le int;
  _bucket int;
  _altera int;
  _envia text := 'sim';
BEGIN
  PERFORM pg_temp.como(_papel, _claims);
  SELECT count(*) INTO _le FROM storage.objects WHERE bucket_id = 'prova-r094';
  SELECT count(*) INTO _bucket FROM storage.buckets WHERE id = 'prova-r094';
  BEGIN
    INSERT INTO storage.objects (bucket_id, name) VALUES ('prova-r094', 'novo-' || gen_random_uuid());
  EXCEPTION WHEN insufficient_privilege THEN
    _envia := 'nao';
  END;
  UPDATE storage.objects SET user_metadata = '{"r094": true}'
   WHERE bucket_id = 'prova-r094' AND name = 'existente.txt';
  GET DIAGNOSTICS _altera = ROW_COUNT;
  RESET ROLE;
  RETURN format('le:%s envia:%s altera:%s bucket:%s', least(_le, 1), _envia, _altera, _bucket);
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
  viva text := pg_temp.id('viva')::text;
BEGIN
  PERFORM pg_temp.confere('sessão viva', 'authenticated', pg_temp.claims(viva, p),
    'le:1 envia:sim altera:1 bucket:1');
  PERFORM pg_temp.confere('token sem session_id', 'authenticated',
    jsonb_build_object('role', 'authenticated', 'sub', p), 'le:1 envia:sim altera:1 bucket:1');
  PERFORM pg_temp.confere('sessão que não existe', 'authenticated',
    pg_temp.claims(gen_random_uuid()::text, p), 'le:0 envia:nao altera:0 bucket:0');
  PERFORM pg_temp.confere('sessão de outra pessoa', 'authenticated',
    pg_temp.claims(viva, pg_temp.id('outra')), 'le:0 envia:nao altera:0 bucket:0');
  PERFORM pg_temp.confere('sessão vencida (not_after)', 'authenticated',
    pg_temp.claims(pg_temp.id('vencida')::text, p), 'le:0 envia:nao altera:0 bucket:0');
  PERFORM pg_temp.confere('session_id que não é uuid', 'authenticated',
    pg_temp.claims('x', p), 'le:0 envia:nao altera:0 bucket:0');

  -- "sair": a sessão é apagada e o MESMO token deixa de valer nos arquivos
  DELETE FROM auth.sessions WHERE id = viva::uuid;
  PERFORM pg_temp.confere('depois de apagar a sessão', 'authenticated', pg_temp.claims(viva, p),
    'le:0 envia:nao altera:0 bucket:0');
END $$;

-- visitante: a política é só de authenticated; o bucket público segue legível
DO $$
DECLARE _n int;
BEGIN
  PERFORM pg_temp.como('anon', jsonb_build_object('role', 'anon'));
  SELECT count(*) INTO _n FROM storage.objects WHERE bucket_id = 'prova-r094';
  RESET ROLE;
  IF _n < 1 THEN
    RAISE EXCEPTION 'FALHOU: o visitante deixou de ler o bucket público';
  END IF;
  RAISE NOTICE 'OK: Storage recusa sessão apagada; viva, token sem sessão e visitante passam';
END $$;

ROLLBACK;
