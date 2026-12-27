-- Observação da ficha só da equipe e e-mail digitado pela equipe que não liga
-- ficha a conta (migração 20261124003143, R62), pela API de verdade: sessão
-- authenticator com o papel e o JWT de cada pessoa (por isso roda como
-- supabase_admin; ver scripts/test-db-local.mjs).
--   observação: a equipe lê e grava; cliente dono da ficha (por auth_user_id e
--     por user_id), profissional, equipe de outra loja e anônimo, nada;
--   a coluna antiga (clients.notes) não aceita texto, nem do servidor;
--   brizu_salvar_ficha: uma transação, só sobre a versão lida;
--   e-mail: o da equipe não liga (com contraprova: sem a marca, ligaria; sem o
--     gatilho, a equipe marcaria), o informado pelo cliente liga;
--   e-mail de ficha com conta não muda pela equipe.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
-- roda um SQL que devolve um texto como a pessoa (ou anônimo); recusa vira o motivo
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  IF _quem = 'anonimo' THEN
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
    SET LOCAL ROLE anon;
  ELSE
    IF pg_temp.id(_quem) IS NULL THEN RAISE EXCEPTION 'FALHOU: pessoa % sem id', _quem; END IF;
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
  END IF;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege OR raise_exception OR check_violation THEN
    v := SQLSTATE || ':' || SQLERRM;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
-- o Salvar da ficha, sobre a versão atual (lida por fora da RLS)
CREATE FUNCTION pg_temp.versao(_ficha text) RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT updated_at FROM public.clients WHERE id = pg_temp.id(_ficha)
$f$;
CREATE FUNCTION pg_temp.salvar(_quem text, _ficha text, _email text, _obs text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format(
    'SELECT public.brizu_salvar_ficha(%L, %L, %L, %L, %L, %L)',
    pg_temp.id(_ficha), pg_temp.versao(_ficha), 'Nome Salvo', _email, '1904-03-05', _obs))
$f$;
CREATE FUNCTION pg_temp.texto(_ficha text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT texto FROM public.brizu_observacoes_da_ficha WHERE client_id = pg_temp.id(_ficha)
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text), pg_temp.como(text, text),
  pg_temp.versao(text), pg_temp.salvar(text, text, text, text), pg_temp.texto(text) TO PUBLIC;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_recep uuid := gen_random_uuid(); v_prof uuid := gen_random_uuid();
  v_cli uuid := gen_random_uuid(); v_legado uuid := gen_random_uuid(); v_dona_b uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_ro uuid; v_f uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-obs-' || u || '@teste.invalid' FROM unnest(ARRAY[v_dona, v_recep, v_prof, v_cli, v_legado, v_dona_b]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Obs A', 'prova-obs-a-' || v_dona, now() + interval '10 days') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova Obs B', 'prova-obs-b-' || v_dona_b, now() + interval '10 days') RETURNING id INTO v_loja_b;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Obs RO', 'prova-obs-ro-' || v_dona, now() - interval '60 days') RETURNING id INTO v_ro;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_recep, 'reception'), (v_loja, v_prof, 'professional'),
    (v_loja_b, v_dona_b, 'owner'), (v_ro, v_dona, 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO ids VALUES ('dona', v_dona), ('recep', v_recep), ('prof', v_prof), ('cliente', v_cli),
    ('legado', v_legado), ('dona_b', v_dona_b), ('loja', v_loja), ('loja_b', v_loja_b);
  INSERT INTO public.clients (shop_id, name, phone, email, auth_user_id)
  VALUES (v_loja, 'Com Conta', '11922220001', 'titular@teste.invalid', v_cli) RETURNING id INTO v_f;
  INSERT INTO ids VALUES ('com_conta', v_f);
  INSERT INTO public.clients (shop_id, name, phone, user_id)
  VALUES (v_loja, 'Legado', '11922220002', v_legado) RETURNING id INTO v_f;
  INSERT INTO ids VALUES ('ficha_legada', v_f);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Sem Conta', '11922220003') RETURNING id INTO v_f;
  INSERT INTO ids VALUES ('sem_conta', v_f);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_ro, 'Na RO', '11922220004') RETURNING id INTO v_f;
  INSERT INTO ids VALUES ('ficha_ro', v_f);
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.brizu_observacoes_da_ficha (client_id, shop_id, texto) VALUES
    (pg_temp.id('com_conta'), v_loja, 'nota da equipe'), (pg_temp.id('ficha_legada'), v_loja, 'nota da equipe');
END $$;

-- privilégios: nada para anon; authenticated não grava loja nem carimbo; TRUNCATE nunca
DO $$
BEGIN
  PERFORM pg_temp.confere(
    NOT has_any_column_privilege('anon', 'public.brizu_observacoes_da_ficha', 'SELECT, INSERT, UPDATE')
    AND NOT has_table_privilege('anon', 'public.brizu_observacoes_da_ficha', 'DELETE, TRUNCATE')
    AND NOT has_table_privilege('authenticated', 'public.brizu_observacoes_da_ficha', 'TRUNCATE')
    AND NOT has_column_privilege('authenticated', 'public.brizu_observacoes_da_ficha', 'shop_id', 'UPDATE')
    AND NOT has_column_privilege('authenticated', 'public.brizu_observacoes_da_ficha', 'client_id', 'UPDATE'),
    'privilégio a mais em brizu_observacoes_da_ficha');
  PERFORM pg_temp.confere(
    NOT has_column_privilege('authenticated', 'public.clients', 'email_informado_pelo_cliente', 'UPDATE'),
    'a API pode marcar a origem do e-mail');
  PERFORM pg_temp.confere(
    NOT has_function_privilege('anon', 'public.brizu_salvar_ficha(uuid, timestamptz, text, text, date, text)', 'EXECUTE'),
    'anon executa brizu_salvar_ficha');
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;

-- quem lê e quem grava a observação
DO $$
DECLARE r text; q text; f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['com_conta', 'ficha_legada'] LOOP
    q := format('SELECT string_agg(texto, '','') FROM public.brizu_observacoes_da_ficha WHERE client_id = %L', pg_temp.id(f));
    PERFORM pg_temp.confere(pg_temp.como('dona', q) = 'nota da equipe', 'a dona não lê a observação');
    PERFORM pg_temp.confere(pg_temp.como('recep', q) = 'nota da equipe', 'a recepção não lê a observação');
    PERFORM pg_temp.confere(pg_temp.como('cliente', q) IS NULL, 'o cliente lê a observação da equipe');
    PERFORM pg_temp.confere(pg_temp.como('legado', q) IS NULL, 'o cliente (user_id) lê a observação da equipe');
    PERFORM pg_temp.confere(pg_temp.como('prof', q) IS NULL, 'o profissional lê a observação sem o registro de acesso');
    PERFORM pg_temp.confere(pg_temp.como('dona_b', q) IS NULL, 'outra loja lê a observação');
    PERFORM pg_temp.confere(pg_temp.como('anonimo', q) LIKE '42501:%', 'anônimo lê a observação');
  END LOOP;
  -- o dono continua lendo a própria ficha (as políticas de novidades, clube e
  -- fidelidade dependem disso), sem texto nenhum nela
  r := pg_temp.como('cliente', format('SELECT name || coalesce(notes, ''/vazio'') FROM public.clients WHERE id = %L', pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r = 'Com Conta/vazio', 'a ficha do cliente: ' || coalesce(r, 'NULL'));

  -- gravar direto na tabela
  FOREACH q IN ARRAY ARRAY['cliente', 'legado', 'prof', 'dona_b'] LOOP
    r := pg_temp.como(q, format('WITH x AS (UPDATE public.brizu_observacoes_da_ficha SET texto = ''invasao'' WHERE client_id = %L RETURNING 1) SELECT count(*)::text FROM x', pg_temp.id('com_conta')));
    PERFORM pg_temp.confere(r = '0' OR r LIKE '42501:%', q || ' mudou a observação: ' || r);
    r := pg_temp.como(q, format('WITH x AS (DELETE FROM public.brizu_observacoes_da_ficha WHERE client_id = %L RETURNING 1) SELECT count(*)::text FROM x', pg_temp.id('com_conta')));
    PERFORM pg_temp.confere(r = '0' OR r LIKE '42501:%', q || ' apagou a observação: ' || r);
    r := pg_temp.como(q, format('INSERT INTO public.brizu_observacoes_da_ficha (client_id, shop_id, texto) VALUES (%L, %L, ''invasao'') RETURNING ''gravou''', pg_temp.id('sem_conta'), pg_temp.id('loja')));
    PERFORM pg_temp.confere(r LIKE '42501:%', q || ' criou observação: ' || r);
    r := pg_temp.salvar(q, 'com_conta', NULL, 'invasao');
    PERFORM pg_temp.confere(r = 'sem_permissao', q || ' salvou a ficha: ' || r);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.salvar('anonimo', 'com_conta', NULL, 'invasao') LIKE '42501:%', 'anônimo salvou a ficha');
  -- a dona da loja B põe a ficha da loja A como se fosse dela
  r := pg_temp.como('dona_b', format('INSERT INTO public.brizu_observacoes_da_ficha (client_id, shop_id, texto) VALUES (%L, %L, ''invasao'') RETURNING ''gravou''', pg_temp.id('sem_conta'), pg_temp.id('loja_b')));
  PERFORM pg_temp.confere(r LIKE '42501:ficha_de_outra_loja%', 'observação em ficha de outra loja: ' || r);
  -- a coluna antiga recusa texto e aceita NULL (app aberto na versão anterior)
  r := pg_temp.como('recep', format('UPDATE public.clients SET notes = ''texto'' WHERE id = %L RETURNING ''gravou''', pg_temp.id('sem_conta')));
  PERFORM pg_temp.confere(r LIKE 'P0001:Nada foi salvo.%', 'clients.notes aceitou texto: ' || r);
  r := pg_temp.como('recep', format('UPDATE public.clients SET notes = NULL, name = ''Pelo App Antigo'' WHERE id = %L RETURNING name', pg_temp.id('sem_conta')));
  PERFORM pg_temp.confere(r = 'Pelo App Antigo', 'o app antigo não salva o resto: ' || r);
END $$;
RESET SESSION AUTHORIZATION;
DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.texto('com_conta') = 'nota da equipe' AND pg_temp.texto('sem_conta') IS NULL, 'a observação mudou por fora da equipe');
  PERFORM pg_temp.confere((SELECT name FROM public.clients WHERE id = pg_temp.id('com_conta')) = 'Com Conta', 'a ficha mudou por fora da equipe');
END $$;
SET LOCAL SESSION AUTHORIZATION authenticator;

-- brizu_salvar_ficha
DO $$
DECLARE r text; v_velha timestamptz := pg_temp.versao('sem_conta') - interval '1 second';
BEGIN
  r := pg_temp.salvar('recep', 'sem_conta', ' Ana@Teste.Invalid ', '  Prefere manhã  ');
  PERFORM pg_temp.confere(r = 'ok', 'a recepção não salvou a ficha: ' || r);
  r := pg_temp.como('recep', format('SELECT public.brizu_salvar_ficha(%L, %L, ''Atropelo'', NULL, NULL, ''atropelo'')', pg_temp.id('sem_conta'), v_velha));
  PERFORM pg_temp.confere(r = 'mudou', 'gravou sobre uma versão velha: ' || r);
  r := pg_temp.salvar('dona', 'com_conta', 'trocado@teste.invalid', 'nota nova');
  PERFORM pg_temp.confere(r = 'ok', 'a dona não salvou a ficha com conta: ' || r);
  -- por fora da função, o banco recusa o e-mail do titular
  r := pg_temp.como('dona', format('UPDATE public.clients SET email = ''trocado@teste.invalid'' WHERE id = %L RETURNING ''gravou''', pg_temp.id('com_conta')));
  PERFORM pg_temp.confere(r LIKE '42501:email_de_ficha_com_conta%', 'a equipe trocou o e-mail do titular: ' || r);
  r := pg_temp.como('dona', format('UPDATE public.clients SET email = ''trocado@teste.invalid'' WHERE id = %L RETURNING ''gravou''', pg_temp.id('ficha_legada')));
  PERFORM pg_temp.confere(r LIKE '42501:email_de_ficha_com_conta%', 'a equipe trocou o e-mail da ficha legada: ' || r);
  -- plano sem escrita: nada é gravado
  r := pg_temp.salvar('dona', 'ficha_ro', NULL, 'nota');
  PERFORM pg_temp.confere(r LIKE '42501:%', 'loja somente leitura salvou a ficha: ' || r);
  -- texto acima do limite: a ficha inteira volta atrás
  r := pg_temp.salvar('recep', 'ficha_legada', NULL, repeat('x', 1001));
  PERFORM pg_temp.confere(r LIKE '23514:%', 'observação acima do limite: ' || r);
END $$;
RESET SESSION AUTHORIZATION;
DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.texto('sem_conta') = 'Prefere manhã', 'a observação não ficou gravada');
  PERFORM pg_temp.confere((SELECT name = 'Nome Salvo' AND email = 'ana@teste.invalid' AND birthday = '1904-03-05'
                                  AND notes IS NULL AND NOT email_informado_pelo_cliente
                             FROM public.clients WHERE id = pg_temp.id('sem_conta')), 'a ficha não ficou como foi salva');
  PERFORM pg_temp.confere(pg_temp.texto('com_conta') = 'nota nova'
    AND (SELECT email FROM public.clients WHERE id = pg_temp.id('com_conta')) = 'titular@teste.invalid', 'ficha com conta mal gravada');
  PERFORM pg_temp.confere((SELECT name FROM public.clients WHERE id = pg_temp.id('ficha_legada')) = 'Legado'
    AND pg_temp.texto('ficha_legada') = 'nota da equipe', 'gravação pela metade');
  PERFORM pg_temp.confere(pg_temp.texto('ficha_ro') IS NULL, 'loja somente leitura ficou com observação');
  -- o app omite o que está vazio (supabase-js descarta undefined): omitido apaga
  PERFORM pg_temp.confere(pg_temp.como('recep', format(
    'SELECT public.brizu_salvar_ficha(_ficha_id => %L, _versao => %L, _nome => ''Só Nome'')',
    pg_temp.id('ficha_legada'), pg_temp.versao('ficha_legada'))) = 'ok', 'chamada com argumentos omitidos');
  PERFORM pg_temp.confere(pg_temp.texto('ficha_legada') IS NULL
    AND (SELECT birthday IS NULL AND name = 'Só Nome' FROM public.clients WHERE id = pg_temp.id('ficha_legada')), 'omitido não apagou');
  -- vazio apaga a linha
  PERFORM pg_temp.confere(pg_temp.salvar('recep', 'sem_conta', NULL, ' ') = 'ok', 'a recepção não esvaziou a observação');
  PERFORM pg_temp.confere(pg_temp.texto('sem_conta') IS NULL, 'observação vazia não apagou');
  -- a observação não muda de ficha, nem pelo servidor
  BEGIN
    UPDATE public.brizu_observacoes_da_ficha SET client_id = pg_temp.id('sem_conta') WHERE client_id = pg_temp.id('com_conta');
    RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'a observação mudou de ficha';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- ficha anonimizada não volta a ter observação, nem pelo servidor
  UPDATE public.clients SET anonimizada_em = now() WHERE id = pg_temp.id('sem_conta');
  BEGIN
    INSERT INTO public.brizu_observacoes_da_ficha (client_id, shop_id, texto) VALUES (pg_temp.id('sem_conta'), pg_temp.id('loja'), 'volta');
    RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'aceitou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

-- a ligação por e-mail. Uma conta que confirma o e-mail pelo link (prova de
-- posse gravada) procura as fichas com o mesmo e-mail
CREATE FUNCTION pg_temp.confirmar_conta(_n text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, email, confirmation_sent_at, raw_app_meta_data)
  VALUES (v, 'prova-obs-' || _n || '@teste.invalid', now() - interval '1 minute', '{"provider":"email"}');
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.ficha_pela_equipe(_n text, _fone text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE r text;
BEGIN
  SET LOCAL SESSION AUTHORIZATION authenticator;
  -- a equipe ainda tenta se passar pelo cliente
  r := pg_temp.como('recep', format('INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
    VALUES (%L, ''Pela Equipe'', %L, %L, true) RETURNING id::text', pg_temp.id('loja'), _fone, 'prova-obs-' || _n || '@teste.invalid'));
  RESET SESSION AUTHORIZATION;
  RETURN r::uuid;
END $f$;
CREATE FUNCTION pg_temp.conta(_ficha uuid) RETURNS uuid LANGUAGE sql AS $f$
  SELECT auth_user_id FROM public.clients WHERE id = _ficha
$f$;

DO $$
DECLARE v_f uuid; v_c uuid; v_def text; v_mut text; v_assinatura regprocedure;
BEGIN
  -- digitado pela equipe: não liga
  v_f := pg_temp.ficha_pela_equipe('a', '11922220011');
  PERFORM pg_temp.confere(NOT (SELECT email_informado_pelo_cliente FROM public.clients WHERE id = v_f), 'a equipe marcou o e-mail como do cliente');
  PERFORM pg_temp.confirmar_conta('a');
  PERFORM pg_temp.confere(pg_temp.conta(v_f) IS NULL, 'o e-mail digitado pela equipe ligou a ficha à conta');

  -- informado pelo cliente (o servidor marca): liga
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (pg_temp.id('loja'), 'Pelo Cliente', '11922220012', 'prova-obs-b@teste.invalid', true) RETURNING id INTO v_f;
  v_c := pg_temp.confirmar_conta('b');
  PERFORM pg_temp.confere(pg_temp.conta(v_f) = v_c, 'o e-mail informado pelo cliente deveria ligar');

  -- sem a marca (ficha de antes da migração, ou servidor que não sabe a origem): não liga
  INSERT INTO public.clients (shop_id, name, phone, email)
  VALUES (pg_temp.id('loja'), 'De Antes', '11922220013', 'prova-obs-c@teste.invalid') RETURNING id INTO v_f;
  PERFORM pg_temp.confirmar_conta('c');
  PERFORM pg_temp.confere(pg_temp.conta(v_f) IS NULL, 'e-mail de origem desconhecida ligou a ficha');

  -- informado pelo cliente e depois trocado pela equipe: a marca cai
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (pg_temp.id('loja'), 'Trocada', '11922220014', 'outro@teste.invalid', true) RETURNING id INTO v_f;
  INSERT INTO ids VALUES ('trocada', v_f);
  SET LOCAL SESSION AUTHORIZATION authenticator;
  PERFORM pg_temp.confere(pg_temp.salvar('recep', 'trocada', 'prova-obs-d@teste.invalid', NULL) = 'ok', 'a recepção não trocou o e-mail');
  RESET SESSION AUTHORIZATION;
  PERFORM pg_temp.confirmar_conta('d');
  PERFORM pg_temp.confere(pg_temp.conta(v_f) IS NULL, 'o e-mail trocado pela equipe ligou a ficha');

  -- a ficha com e-mail da equipe não torna ambígua a do próprio cliente
  v_f := pg_temp.ficha_pela_equipe('e', '11922220015');
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (pg_temp.id('loja'), 'Do Cliente', '11922220016', 'prova-obs-e@teste.invalid', true) RETURNING id INTO v_f;
  v_c := pg_temp.confirmar_conta('e');
  PERFORM pg_temp.confere(pg_temp.conta(v_f) = v_c, 'a ficha da equipe impediu a ligação da ficha do cliente');

  -- gatilho da ficha: gravada na sessão do titular, com o e-mail provado dele
  v_c := pg_temp.confirmar_conta('f');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_c, 'role', 'authenticated')::text, true);
  INSERT INTO public.clients (shop_id, name, phone, email)
  VALUES (pg_temp.id('loja'), 'Sem marca', '11922220017', 'prova-obs-f@teste.invalid') RETURNING id INTO v_f;
  PERFORM pg_temp.confere(pg_temp.conta(v_f) IS NULL, 'o gatilho da ficha ligou pelo e-mail sem a marca');
  DELETE FROM public.clients WHERE id = v_f;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (pg_temp.id('loja'), 'Com marca', '11922220018', 'prova-obs-f@teste.invalid', true) RETURNING id INTO v_f;
  PERFORM pg_temp.confere(pg_temp.conta(v_f) = v_c, 'o gatilho da ficha deveria ligar pelo e-mail informado');
  PERFORM set_config('request.jwt.claims', '', true);

  -- CONTRAPROVAS: sem cada peça, o buraco volta (senão os casos acima não provam nada)
  -- 1) a ligação sem a condição da marca
  v_assinatura := 'private.brizu_cadastro_ligar_canal(uuid, text, timestamptz)'::regprocedure;
  v_def := pg_get_functiondef(v_assinatura);
  v_mut := replace(v_def, 'AND c.email_informado_pelo_cliente', '');
  PERFORM pg_temp.confere(v_mut <> v_def, 'mutação 1 não mudou a função');
  EXECUTE v_mut;
  v_f := pg_temp.ficha_pela_equipe('m1', '11922220021');
  v_c := pg_temp.confirmar_conta('m1');
  PERFORM pg_temp.confere(pg_temp.conta(v_f) = v_c, 'contraprova 1: sem a condição, o e-mail da equipe deveria ligar');
  EXECUTE v_def;
  -- 2) sem o gatilho da origem, a equipe marcaria o e-mail como do cliente
  ALTER TABLE public.clients DISABLE TRIGGER a2_brizu_origem_do_email;
  v_f := pg_temp.ficha_pela_equipe('m2', '11922220022');
  v_c := pg_temp.confirmar_conta('m2');
  PERFORM pg_temp.confere(pg_temp.conta(v_f) = v_c, 'contraprova 2: sem o gatilho, a equipe deveria conseguir ligar');
  ALTER TABLE public.clients ENABLE TRIGGER a2_brizu_origem_do_email;
  -- 3) o gatilho da ficha sem a condição da marca
  v_assinatura := 'private.brizu_cadastro_ficha_liga_conta()'::regprocedure;
  v_def := pg_get_functiondef(v_assinatura);
  v_mut := replace(v_def, 'AND NEW.email_informado_pelo_cliente', '');
  PERFORM pg_temp.confere(v_mut <> v_def, 'mutação 3 não mudou a função');
  EXECUTE v_mut;
  v_c := pg_temp.confirmar_conta('m3');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_c, 'role', 'authenticated')::text, true);
  INSERT INTO public.clients (shop_id, name, phone, email)
  VALUES (pg_temp.id('loja'), 'M3', '11922220023', 'prova-obs-m3@teste.invalid') RETURNING id INTO v_f;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.confere(pg_temp.conta(v_f) = v_c, 'contraprova 3: sem a condição, o gatilho da ficha deveria ligar');
  EXECUTE v_def;
END $$;

ROLLBACK;
