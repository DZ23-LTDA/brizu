-- Fuso sugerido pelo município e confirmado pela loja (20261124003260).
--
-- Pela API de verdade (session_user authenticator, papel authenticated e o JWT de cada pessoa):
--   * todo município tem fuso válido; os casos que fogem da regra da UF estão certos;
--   * a dona e a administradora confirmam; gerente, recepção, outra pessoa e anon não;
--   * mesmo relógio de Brasília confirma; relógio diferente só guarda a escolha, e o timezone fica;
--   * ninguém grava as colunas direto pela API, nem no cadastro;
--   * mudar para município de outro fuso desfaz a resposta; do mesmo fuso, não; mudar outra coisa, não.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void
LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN _uid IS NULL THEN json_build_object('role', 'anon')::text
         ELSE json_build_object('sub', _uid, 'role', 'authenticated')::text END, true);
  SET SESSION AUTHORIZATION authenticator;
  IF _uid IS NULL THEN SET LOCAL ROLE anon; ELSE SET LOCAL ROLE authenticated; END IF;
END $f$;

CREATE FUNCTION pg_temp.volta() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
END $f$;

-- roda o comando como a pessoa; devolve 'ok:<linhas>' ou 'erro:<sqlstate>'
CREATE FUNCTION pg_temp.tenta(_uid uuid, _sql text) RETURNS text
LANGUAGE plpgsql AS $f$
DECLARE v text; n int;
BEGIN
  PERFORM pg_temp.como(_uid);
  BEGIN
    EXECUTE _sql;
    GET DIAGNOSTICS n = ROW_COUNT;
    v := 'ok:' || n;
  EXCEPTION WHEN OTHERS THEN
    v := 'erro:' || SQLSTATE;
  END;
  PERFORM pg_temp.volta();
  RETURN v;
END $f$;

-- 'escolhido|confirmado?|timezone'
CREATE FUNCTION pg_temp.estado(_loja uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(fuso_escolhido, 'nulo') || '|' || (fuso_confirmado_em IS NOT NULL) || '|' || timezone
    FROM public.shops WHERE id = _loja
$f$;

CREATE FUNCTION pg_temp.confere(_o_que text, _veio text, _devia text) RETURNS void
LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _devia THEN
    RAISE EXCEPTION '%: devia ser %, veio %', _o_que, _devia, _veio;
  END IF;
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_admin constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_outra constant uuid := gen_random_uuid();
  v_loja uuid;
  v_rpc text;
  v_antes timestamptz;
  v_lista text;
BEGIN
  -- 1) os municípios
  SELECT string_agg(f, ',') INTO v_lista FROM (
    SELECT DISTINCT fuso AS f FROM public.brizu_municipios
    EXCEPT SELECT name FROM pg_timezone_names) x;
  PERFORM pg_temp.confere('fusos desconhecidos', v_lista, NULL);
  SELECT string_agg(nome, ', ' ORDER BY codigo_ibge) INTO v_lista FROM public.brizu_municipios
   WHERE fuso = 'America/Eirunepe';
  PERFORM pg_temp.confere('oeste do Amazonas', v_lista,
    'Amaturá, Atalaia do Norte, Benjamin Constant, Eirunepé, Envira, Guajará, Ipixuna, Itamarati, Jutaí, São Paulo de Olivença, Tabatinga');
  SELECT string_agg(nome, ', ') INTO v_lista FROM public.brizu_municipios WHERE fuso = 'America/Noronha';
  PERFORM pg_temp.confere('Noronha', v_lista, 'Fernando de Noronha');
  -- quantas horas atrás de UTC, por UF (só AM e PE têm dois relógios)
  SELECT string_agg(uf || ':' || horas, ' ' ORDER BY uf) INTO v_lista FROM (
    SELECT uf, string_agg(DISTINCT h::text, '/' ORDER BY h::text) AS horas FROM (
      SELECT uf, (extract(epoch FROM (now() AT TIME ZONE 'UTC') - (now() AT TIME ZONE fuso)) / 3600)::int AS h
        FROM public.brizu_municipios) x GROUP BY uf) y;
  PERFORM pg_temp.confere('relógio por UF', v_lista,
    'AC:5 AL:3 AM:4/5 AP:3 BA:3 CE:3 DF:3 ES:3 GO:3 MA:3 MG:3 MS:4 MT:4 PA:3 PB:3 PE:2/3 PI:3 PR:3 RJ:3 RN:3 RO:4 RR:4 RS:3 SC:3 SE:3 SP:3 TO:3');

  -- 2) a loja, em São Paulo/SP
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-3260-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_admin, v_gerente, v_recepcao, v_outra]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone, city, state, codigo_ibge)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova 3260', 'prova-3260-' || replace(v_dona::text, '-', ''),
          'active', now() + interval '7 days', 'America/Sao_Paulo', 'São Paulo', 'SP', 3550308)
  RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'), (v_loja, v_recepcao, 'reception');
  SET LOCAL session_replication_role = origin;
  v_rpc := format('SELECT public.brizu_confirmar_fuso_da_loja(%L, ''America/Sao_Paulo'')', v_loja);

  PERFORM pg_temp.confere('loja nova', pg_temp.estado(v_loja), 'nulo|false|America/Sao_Paulo');

  -- 3) quem não pode
  PERFORM pg_temp.confere('gerente', pg_temp.tenta(v_gerente, v_rpc), 'erro:42501');
  PERFORM pg_temp.confere('recepção', pg_temp.tenta(v_recepcao, v_rpc), 'erro:42501');
  PERFORM pg_temp.confere('outra pessoa', pg_temp.tenta(v_outra, v_rpc), 'erro:42501');
  PERFORM pg_temp.confere('anon', pg_temp.tenta(NULL, v_rpc), 'erro:42501');
  PERFORM pg_temp.confere('direto na coluna', pg_temp.tenta(v_dona, format(
    'UPDATE public.shops SET fuso_escolhido = ''America/Sao_Paulo'', fuso_confirmado_em = now() WHERE id = %L', v_loja)),
    'erro:42501');
  PERFORM pg_temp.confere('no cadastro', pg_temp.tenta(v_outra, format(
    'INSERT INTO public.shops (ramos, owner_id, name, slug, fuso_escolhido) VALUES (ARRAY[''barbearia''], %L, ''X 3260'', %L, ''America/Sao_Paulo'')',
    v_outra, 'x-3260-' || replace(v_outra::text, '-', ''))), 'erro:42501');
  PERFORM pg_temp.confere('ninguém gravou', pg_temp.estado(v_loja), 'nulo|false|America/Sao_Paulo');

  -- 4) quem pode, e o que cada resposta faz
  PERFORM pg_temp.confere('dona', pg_temp.tenta(v_dona, v_rpc), 'ok:1');
  PERFORM pg_temp.confere('dona confirmou', pg_temp.estado(v_loja), 'America/Sao_Paulo|true|America/Sao_Paulo');
  PERFORM pg_temp.confere('admin escolhe Manaus', pg_temp.tenta(v_admin, format(
    'SELECT public.brizu_confirmar_fuso_da_loja(%L, ''America/Manaus'')', v_loja)), 'ok:1');
  PERFORM pg_temp.confere('relógio diferente não confirma', pg_temp.estado(v_loja),
    'America/Manaus|false|America/Sao_Paulo');
  PERFORM pg_temp.confere('Bahia marca a mesma hora', pg_temp.tenta(v_dona, format(
    'SELECT public.brizu_confirmar_fuso_da_loja(%L, ''America/Bahia'')', v_loja)), 'ok:1');
  PERFORM pg_temp.confere('Bahia confirma', pg_temp.estado(v_loja), 'America/Bahia|true|America/Sao_Paulo');
  PERFORM pg_temp.confere('fuso de fora do Brasil', pg_temp.tenta(v_dona, format(
    'SELECT public.brizu_confirmar_fuso_da_loja(%L, ''America/Buenos_Aires'')', v_loja)), 'erro:23514');
  PERFORM pg_temp.confere('fuso que não existe', pg_temp.tenta(v_dona, format(
    'SELECT public.brizu_confirmar_fuso_da_loja(%L, ''Lua/Cratera'')', v_loja)), 'erro:22023');
  PERFORM pg_temp.confere('fuso nulo', pg_temp.tenta(v_dona, format(
    'SELECT public.brizu_confirmar_fuso_da_loja(%L, NULL)', v_loja)), 'erro:22023');
  PERFORM pg_temp.confere('erros não mudam nada', pg_temp.estado(v_loja), 'America/Bahia|true|America/Sao_Paulo');

  -- 5) quando a resposta deixa de valer (a cidade em texto: o código muda pelo gatilho da 2730)
  PERFORM pg_temp.tenta(v_dona, v_rpc);
  SELECT fuso_confirmado_em INTO v_antes FROM public.shops WHERE id = v_loja;
  PERFORM pg_temp.confere('mudar o nome', pg_temp.tenta(v_dona, format(
    'UPDATE public.shops SET name = ''Prova 3260 b'' WHERE id = %L', v_loja)), 'ok:1');
  PERFORM pg_temp.confere('mudar para Campinas', pg_temp.tenta(v_dona, format(
    'UPDATE public.shops SET city = ''Campinas'', state = ''SP'' WHERE id = %L', v_loja)), 'ok:1');
  PERFORM pg_temp.confere('mesmo fuso mantém', pg_temp.estado(v_loja), 'America/Sao_Paulo|true|America/Sao_Paulo');
  PERFORM pg_temp.confere('mudar para Manaus', pg_temp.tenta(v_dona, format(
    'UPDATE public.shops SET city = ''Manaus'', state = ''AM'' WHERE id = %L', v_loja)), 'ok:1');
  PERFORM pg_temp.confere('outro fuso pergunta de novo', pg_temp.estado(v_loja), 'nulo|false|America/Sao_Paulo');
END $$;

ROLLBACK;
