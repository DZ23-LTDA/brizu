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
      'INSERT INTO public.shops (owner_id, name, slug, plan, plan_status) VALUES (%L, ''Ataque'', %L, ''enterprise'', ''active'')'
    WHEN 'teste sem fim' THEN
      'INSERT INTO public.shops (owner_id, name, slug, trial_ends_at) VALUES (%L, ''Ataque'', %L, ''2099-01-01'')'
    WHEN 'sem nada marcado' THEN
      'INSERT INTO public.shops (owner_id, name, slug) VALUES (%L, ''Ataque'', %L)'
    WHEN 'lote' THEN
      'INSERT INTO public.shops (owner_id, name, slug, plan) SELECT %L, ''Ataque'', %L || g, ''enterprise'' FROM generate_series(1, 3) g'
    END, _dona, 'ataque-3330-' || replace(_dona::text, '-', ''))
$f$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
INSERT INTO ids SELECT n, gen_random_uuid() FROM unnest(ARRAY['atacante', 'dona', 'sem_confirmar']) AS n;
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
  FOREACH v_caso IN ARRAY ARRAY['plano pago', 'teste sem fim', 'sem nada marcado', 'lote'] LOOP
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

-- 4) o que ficou gravado: só o cadastro de verdade, no plano grátis e com 7 dias de teste
DO $$
DECLARE v text;
BEGIN
  PERFORM pg_temp.confere('nenhum ataque gravou',
    (SELECT count(*)::text FROM public.shops WHERE owner_id IN (SELECT id FROM ids WHERE nome <> 'dona')), '0');
  SELECT plan || '|' || plan_status || '|' || (trial_ends_at = now() + interval '7 days') || '|' || (plan_expires_at IS NULL)
    INTO v FROM public.shops WHERE owner_id = (SELECT id FROM ids WHERE nome = 'dona');
  PERFORM pg_temp.confere('cadastro de verdade', v, 'free|active|true|true');
END $$;

-- 5) o servidor cria e apaga (importação do marketplace e /platform)
DO $$
DECLARE n int; v_loja uuid;
BEGIN
  SET LOCAL ROLE service_role;
  INSERT INTO public.shops (owner_id, name, slug, claim_status)
  VALUES ((SELECT id FROM ids WHERE nome = 'atacante'), 'Importada', 'importada-3330', 'imported') RETURNING id INTO v_loja;
  DELETE FROM public.shops WHERE id = v_loja;
  GET DIAGNOSTICS n = ROW_COUNT;
  RESET ROLE;
  PERFORM pg_temp.confere('servidor cria e apaga', n::text, '1');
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
  FOREACH v_caso IN ARRAY ARRAY['plano pago', 'teste sem fim', 'sem nada marcado', 'lote'] LOOP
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
