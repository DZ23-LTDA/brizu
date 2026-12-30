-- R64, itens 10 e 12 (migração 20261124003330): a API não cria nem apaga estabelecimento direto, e a dona não muda o
-- próprio plano. Cada ataque roda como a API roda (sessão authenticator, papel e JWT da pessoa), por isso o arquivo
-- vai como supabase_admin (ver scripts/test-db-local.mjs). No fim, a contraprova: sem as duas camadas o mesmo ataque
-- passa e nasce com acesso pago, então os casos acima reprovariam sem a migração.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_caso text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU (%): esperado %, veio %', _caso, _esperado, _veio;
  END IF;
END $f$;

-- roda o comando como a pessoa (nulo = anon) e devolve 'ok:<linhas>' ou 'erro:<código>:<mensagem>'
CREATE FUNCTION pg_temp.tenta(_uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE n int; v_ret text;
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN _uid IS NULL THEN '{"role":"anon"}'
    ELSE json_build_object('sub', _uid, 'role', 'authenticated')::text END, true);
  EXECUTE CASE WHEN _uid IS NULL THEN 'SET LOCAL ROLE anon' ELSE 'SET LOCAL ROLE authenticated' END;
  BEGIN
    EXECUTE _sql;
    GET DIAGNOSTICS n = ROW_COUNT;
    v_ret := 'ok:' || n;
  EXCEPTION WHEN OTHERS THEN
    v_ret := 'erro:' || SQLSTATE || ':' || SQLERRM;
  END;
  RESET ROLE;
  RETURN v_ret;
END $f$;

CREATE FUNCTION pg_temp.ataque(_caso text, _dona uuid) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT format(CASE _caso
    WHEN 'plano pago' THEN
      'INSERT INTO public.shops (ramos, owner_id, name, slug, plan, plan_status) VALUES (ARRAY[''barbearia''], %L, ''Ataque'', %L, ''enterprise'', ''active'')'
    WHEN 'teste sem fim' THEN
      'INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at) VALUES (ARRAY[''barbearia''], %L, ''Ataque'', %L, ''2099-01-01'')'
    WHEN 'sem nada marcado' THEN
      'INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES (ARRAY[''barbearia''], %L, ''Ataque'', %L)'
    WHEN 'upsert' THEN
      'INSERT INTO public.shops (ramos, owner_id, name, slug, plan) VALUES (ARRAY[''barbearia''], %L, ''Ataque'', %L, ''enterprise'')
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name'
    WHEN 'lote' THEN
      'INSERT INTO public.shops (ramos, owner_id, name, slug, plan) SELECT ARRAY[''barbearia''], %L, ''Ataque'', %L || g, ''enterprise'' FROM generate_series(1, 3) g'
    END, _dona, 'ataque-3330-' || replace(_dona::text, '-', ''))
$f$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
INSERT INTO ids SELECT n, gen_random_uuid() FROM unnest(ARRAY['atacante', 'dona', 'sem_confirmar', 'nova']) AS n;
DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
  SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'prova-3330-' || id || '@teste.invalid', CASE WHEN nome <> 'sem_confirmar' THEN now() END, now(), now()
    FROM ids;
  SET LOCAL session_replication_role = origin;
END $$;
GRANT SELECT ON ids TO PUBLIC;
GRANT EXECUTE ON FUNCTION pg_temp.confere(text, text, text), pg_temp.tenta(uuid, text), pg_temp.ataque(text, uuid) TO PUBLIC;

SET LOCAL SESSION AUTHORIZATION authenticator;

DO $$
DECLARE
  v_atacante constant uuid := (SELECT id FROM ids WHERE nome = 'atacante');
  v_dona constant uuid := (SELECT id FROM ids WHERE nome = 'dona');
  v_sem constant uuid := (SELECT id FROM ids WHERE nome = 'sem_confirmar');
  v_slug constant text := 'prova-3330-' || replace(v_dona::text, '-', '');
  v_caso text;
  v_coluna text;
BEGIN
  -- 1) criar direto: recusado com plano, com teste, neutro e em lote; também sem conta e com e-mail sem confirmar
  FOREACH v_caso IN ARRAY ARRAY['plano pago', 'teste sem fim', 'sem nada marcado', 'upsert', 'lote'] LOOP
    PERFORM pg_temp.confere('criar direto, ' || v_caso,
      left(pg_temp.tenta(v_atacante, pg_temp.ataque(v_caso, v_atacante)), 10), 'erro:42501');
    PERFORM pg_temp.confere('criar direto sem confirmar, ' || v_caso,
      left(pg_temp.tenta(v_sem, pg_temp.ataque(v_caso, v_sem)), 10), 'erro:42501');
    PERFORM pg_temp.confere('criar direto como visitante, ' || v_caso,
      left(pg_temp.tenta(NULL, pg_temp.ataque(v_caso, v_atacante)), 10), 'erro:42501');
  END LOOP;

  -- 2) o cadastro de verdade segue de pé, e só com contato confirmado
  PERFORM pg_temp.confere('cadastro pela função', pg_temp.tenta(v_dona,
    format('SELECT public.brizu_criar_empresa(''Prova 3330'', %L, ARRAY[''salao''])', v_slug)), 'ok:1');
  PERFORM pg_temp.confere('segunda unidade da mesma conta', pg_temp.tenta(v_dona,
    format('SELECT public.brizu_criar_empresa(''Prova 3330 dois'', %L, ARRAY[''salao''])', v_slug || '-2')), 'ok:1');
  PERFORM pg_temp.confere('cadastro sem confirmar', left(pg_temp.tenta(v_sem,
    format('SELECT public.brizu_criar_empresa(''Prova 3330'', %L, ARRAY[''salao''])', v_slug || '-b')), 10), 'erro:42501');

  -- 3) a dona não apaga (para recriar com outro teste) nem muda plano, teste ou origem do que já tem
  PERFORM pg_temp.confere('apagar direto', left(pg_temp.tenta(v_dona,
    format('DELETE FROM public.shops WHERE slug = %L', v_slug)), 10), 'erro:42501');
  FOREACH v_coluna IN ARRAY ARRAY['plan = ''enterprise''', 'plan_status = ''trialing''', 'plan_cycle = ''annual''',
      'plan_expires_at = ''2099-01-01''', 'trial_ends_at = ''2099-01-01''', 'plan_origem = ''manual'''] LOOP
    PERFORM pg_temp.confere('mudar o plano, ' || v_coluna, left(pg_temp.tenta(v_dona,
      format('UPDATE public.shops SET %s WHERE slug = %L', v_coluna, v_slug)), 10), 'erro:42501');
  END LOOP;
  PERFORM pg_temp.confere('mudar o nome continua valendo', pg_temp.tenta(v_dona,
    format('UPDATE public.shops SET name = ''Prova 3330 b'' WHERE slug = %L', v_slug)), 'ok:1');
END $$;

RESET SESSION AUTHORIZATION;

-- 4) o que ficou gravado: só o cadastro de verdade, no plano grátis; 30 dias de teste na primeira unidade e nenhum na
--    segunda (20261124003340)
DO $$
DECLARE v text;
BEGIN
  PERFORM pg_temp.confere('nenhum ataque gravou',
    (SELECT count(*)::text FROM public.shops WHERE owner_id IN (SELECT id FROM ids WHERE nome <> 'dona')), '0');
  SELECT string_agg(plan || '|' || plan_status || '|' || coalesce((trial_ends_at = now() + interval '30 days')::text, 'sem teste') || '|'
                    || (plan_expires_at IS NULL), ' ' ORDER BY slug)
    INTO v FROM public.shops WHERE owner_id = (SELECT id FROM ids WHERE nome = 'dona');
  PERFORM pg_temp.confere('cadastros de verdade', v, 'free|active|true|true free|active|sem teste|true');
END $$;

-- 5) o servidor cria e apaga (importação do marketplace e /platform)
DO $$
DECLARE n int; v_loja uuid;
BEGIN
  SET LOCAL ROLE service_role;
  INSERT INTO public.shops (ramos, owner_id, name, slug, claim_status)
  VALUES (ARRAY['barbearia'], (SELECT id FROM ids WHERE nome = 'atacante'), 'Importada', 'importada-3330', 'imported') RETURNING id INTO v_loja;
  DELETE FROM public.shops WHERE id = v_loja;
  GET DIAGNOSTICS n = ROW_COUNT;
  RESET ROLE;
  PERFORM pg_temp.confere('servidor cria e apaga', n::text, '1');
END $$;

-- 5b) a reivindicação do pré-cadastro cria o estabelecimento com o gatilho ligado; sem e-mail confirmado é recusada e o convite continua valendo
DO $$
DECLARE
  v_admin constant uuid := (SELECT id FROM ids WHERE nome = 'dona');
  v_quem constant uuid := (SELECT id FROM ids WHERE nome = 'nova');
  v_token constant text := encode(sha256(convert_to('prova-3330-' || v_admin, 'UTF8')), 'hex');
  v_import uuid;
  v_cad uuid;
  v_ok boolean;
  v_loja uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.marketplace_imports (created_by, filename, vertical, source)
  VALUES (v_admin, 'prova-3330.csv', 'BARBER', 'manual') RETURNING id INTO v_import;
  INSERT INTO public.pre_registered_businesses (import_id, source, source_url, slug, status, readiness,
    identity_classification, record_hash, name, normalized_name, city, state, vertical, ownership_verified_at)
  VALUES (v_import, 'teste', 'https://teste.invalid/3330/' || v_admin, 'prova-3330-pre-' || replace(v_admin::text, '-', ''),
    'INVITED', 'READY', 'UNIQUE', v_token, 'Prova Reivindicada', 'prova reivindicada', 'Cidade Teste', 'ZZ', 'BARBER', now())
  RETURNING id INTO v_cad;
  INSERT INTO public.pre_registration_claim_invites (pre_registration_id, token_hash, status, expires_at, created_by)
  VALUES (v_cad, v_token, 'ACTIVE', now() + interval '10 days', v_admin);
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  BEGIN
    PERFORM public.redeem_pre_registration_claim(v_token, (SELECT id FROM ids WHERE nome = 'sem_confirmar'), ARRAY['tattoo']);
    RAISE EXCEPTION 'reivindicação sem e-mail confirmado foi aceita';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'CONTA_SEM_EMAIL_CONFIRMADO' THEN RAISE; END IF;
  END;
  SELECT r.ok, r.shop_id INTO v_ok, v_loja FROM public.redeem_pre_registration_claim(v_token, v_quem, ARRAY['tattoo']) r;
  RESET ROLE;
  PERFORM pg_temp.confere('reivindicação', v_ok || '|' ||
    (SELECT (owner_id = v_quem) || '|' || plan || '|' || claim_status FROM public.shops WHERE id = v_loja), 'true|true|free|claimed');
END $$;

-- 6) segunda camada: com o GRANT e as políticas devolvidos por engano, o gatilho sozinho ainda recusa
GRANT INSERT, DELETE ON public.shops TO authenticated;
CREATE POLICY "prova insert" ON public.shops FOR INSERT TO authenticated WITH CHECK (auth.uid() = owner_id);
CREATE POLICY "prova delete" ON public.shops FOR DELETE TO authenticated USING (auth.uid() = owner_id);
DO $$
DECLARE
  v_atacante constant uuid := (SELECT id FROM ids WHERE nome = 'atacante');
  v_dona constant uuid := (SELECT id FROM ids WHERE nome = 'dona');
  v_recusa constant text := 'erro:42501:forbidden: estabelecimento só é criado ou apagado pelo servidor';
  v_caso text;
BEGIN
  FOREACH v_caso IN ARRAY ARRAY['plano pago', 'teste sem fim', 'sem nada marcado', 'upsert', 'lote'] LOOP
    PERFORM pg_temp.confere('só o gatilho, ' || v_caso, pg_temp.tenta(v_atacante, pg_temp.ataque(v_caso, v_atacante)), v_recusa);
  END LOOP;
  PERFORM pg_temp.confere('só o gatilho, apagar',
    pg_temp.tenta(v_dona, format('DELETE FROM public.shops WHERE owner_id = %L', v_dona)), v_recusa);
END $$;

-- 7) contraprova: sem as duas camadas, o ataque passa e nasce com acesso pago
ALTER TABLE public.shops DISABLE TRIGGER shops_00_so_pelo_servidor;
DO $$
DECLARE
  v_atacante constant uuid := (SELECT id FROM ids WHERE nome = 'atacante');
  v_acesso text;
BEGIN
  PERFORM pg_temp.confere('contraprova, o ataque passa',
    pg_temp.tenta(v_atacante, pg_temp.ataque('plano pago', v_atacante)), 'ok:1');
  SELECT p.access INTO v_acesso FROM public.shops s CROSS JOIN LATERAL public.dz23_plan_state(s.id) p
   WHERE s.owner_id = v_atacante;
  PERFORM pg_temp.confere('contraprova, nasce com acesso pago', v_acesso, 'FULL');
END $$;

SELECT 'estabelecimento só pelo servidor: OK' AS resultado;
ROLLBACK;
