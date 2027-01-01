-- O histórico da equipe (20261124003523): quem lê, o que aparece e o que nunca aparece. Roda numa transação e DESFAZ tudo.
-- Só em banco local/de teste.
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT i.id FROM ids i WHERE i.nome = _n $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo; END IF;
END $f$;
-- como o servidor chama. A resposta, ou {"erro": "SQLSTATE:mensagem"}
CREATE FUNCTION pg_temp.ler(_ator uuid, _loja uuid, _antes_de timestamptz DEFAULT NULL, _antes_do_id uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  BEGIN
    SET LOCAL ROLE service_role;
    v := public.brizu_historico_da_equipe(_ator, _loja, _antes_de, _antes_do_id);
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    v := jsonb_build_object('erro', SQLSTATE || ':' || SQLERRM);
  END;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.quem(_p jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $f$ SELECT coalesce(_p ->> 'nome', '<' || (_p ->> 'quem') || '>') $f$;
-- cada linha: ação pessoa de>para dona_anterior por
CREATE FUNCTION pg_temp.linhas(_r jsonb) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT string_agg(concat_ws(' ', i ->> 'acao', pg_temp.quem(i -> 'pessoa'), (i ->> 'de') || '>', '>' || (i ->> 'para'),
                              'antes=' || pg_temp.quem(nullif(i -> 'dona_anterior', 'null')), 'por=' || pg_temp.quem(i -> 'por')), ' | ' ORDER BY n)
    FROM jsonb_array_elements(_r -> 'itens') WITH ORDINALITY AS x (i, n)
$f$;
CREATE FUNCTION pg_temp.registra(_h int, _acao text, _ator text, _pessoa text, _dados jsonb, _loja text DEFAULT 'loja') RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata, created_at, actor_email, ip_address, user_agent, reason)
  VALUES (_acao, pg_temp.id(_ator), pg_temp.id(_pessoa), pg_temp.id(_loja), _dados, now() + make_interval(hours => _h),
          'segredo@teste.invalid', '10.9.9.9', 'segredo', 'segredo')
$f$;

INSERT INTO ids (nome) VALUES ('plataforma'), ('dona'), ('socia'), ('admin'), ('gerente'), ('recepcao'), ('profissional'), ('cliente'), ('estranho'),
  ('ex_membro'), ('dona_de_fora'), ('sem_nome'), ('apagada'), ('nova'), ('do_cadastro'), ('loja'), ('fora'), ('vazia');
DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  -- "apagada" nunca entra em auth.users: é a conta que já não existe
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data)
  SELECT i.id, 'prova-3523-' || i.nome || '@teste.invalid', now(), CASE i.nome WHEN 'do_cadastro' THEN '{"full_name": "  Nome do cadastro "}'::jsonb ELSE '{}'::jsonb END
    FROM ids i WHERE i.nome NOT IN ('loja', 'fora', 'vazia', 'apagada');
  INSERT INTO public.profiles (id, full_name) SELECT i.id, initcap(replace(i.nome, '_', ' ')) FROM ids i
   WHERE i.nome NOT IN ('loja', 'fora', 'vazia', 'apagada', 'sem_nome', 'do_cadastro') ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('plataforma'), 'super_admin');
  INSERT INTO public.shops (ramos, id, owner_id, name, slug, created_at) VALUES
    (ARRAY['barbearia'], pg_temp.id('loja'), pg_temp.id('dona'), 'Prova 3523', 'prova-3523-a', now() - interval '1 year'),
    (ARRAY['barbearia'], pg_temp.id('fora'), pg_temp.id('dona_de_fora'), 'Prova 3523', 'prova-3523-b', now() - interval '1 year'),
    (ARRAY['barbearia'], pg_temp.id('vazia'), pg_temp.id('dona'), 'Prova 3523', 'prova-3523-c', now() + interval '1 day');
  -- a dona fica fora da equipe de propósito: a posse sozinha já dá a leitura
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (pg_temp.id('loja'), pg_temp.id('socia'), 'owner'), (pg_temp.id('loja'), pg_temp.id('admin'), 'admin'), (pg_temp.id('loja'), pg_temp.id('gerente'), 'manager'),
    (pg_temp.id('loja'), pg_temp.id('recepcao'), 'reception'), (pg_temp.id('loja'), pg_temp.id('profissional'), 'professional'),
    (pg_temp.id('fora'), pg_temp.id('dona_de_fora'), 'owner');
  SET LOCAL session_replication_role = origin;
END $$;

-- 1. cada ação e cada jeito de dizer quem é, do mais novo para o mais antigo
SELECT pg_temp.registra(1, 'equipe.entrou', 'ex_membro', 'ex_membro', '{"papel": "reception"}'),
       pg_temp.registra(2, 'equipe.papel_mudou', 'dona', 'ex_membro', '{"de": "reception", "para": "manager"}'),
       pg_temp.registra(3, 'equipe.saiu', 'socia', 'ex_membro', '{"papel": "manager"}'),
       pg_temp.registra(4, 'equipe.entrou', NULL, 'sem_nome', '{"papel": "professional"}'),
       pg_temp.registra(5, 'equipe.saiu', NULL, 'apagada', '{"papel": "reception", "por": "conta_excluida"}'),
       pg_temp.registra(6, 'equipe.entrou', 'plataforma', 'do_cadastro', '{"papel": "admin"}'),
       pg_temp.registra(7, 'shop.change_owner', 'plataforma', 'dona', '{}'),
       pg_temp.registra(7, 'equipe.outra', 'dona', 'dona', '{}'),
       pg_temp.registra(7, 'equipe.saiu', 'dona_de_fora', 'estranho', '{"papel": "manager"}', 'fora');
DO $$
DECLARE r jsonb := pg_temp.ler(pg_temp.id('dona'), pg_temp.id('loja'));
BEGIN
  PERFORM pg_temp.igual('linhas', pg_temp.linhas(r),
    'entrou Nome do cadastro >admin por=<brizu> | saiu <conta_excluida> reception> por=<exclusao> | entrou <sem_nome> >professional por=<sem_autor>'
    || ' | saiu Ex Membro manager> por=Socia | papel_mudou Ex Membro reception> >manager por=Dona | entrou Ex Membro >reception por=<propria>');
  PERFORM pg_temp.igual('página única', r ->> 'proximo', NULL);
  PERFORM pg_temp.igual('só os campos escolhidos', (SELECT string_agg(DISTINCT k, ',' ORDER BY k) FROM jsonb_array_elements(r -> 'itens') i, jsonb_object_keys(i) k),
    'acao,de,dona_anterior,id,para,pessoa,por,quando');
  PERFORM pg_temp.igual('nada de contato, IP ou motivo', (r::text ~ 'segredo|teste.invalid|10\.9')::text, 'false');
END $$;

-- 2. quem lê: a dona e as sócias. Os outros, e o estabelecimento que não existe, recebem a mesma recusa
DO $$
DECLARE x text; c text := 'request.jwt.claims';
BEGIN
  PERFORM pg_temp.igual('a sócia lê o mesmo', pg_temp.ler(pg_temp.id('socia'), pg_temp.id('loja'))::text, pg_temp.ler(pg_temp.id('dona'), pg_temp.id('loja'))::text);
  FOREACH x IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranho', 'ex_membro', 'dona_de_fora', 'plataforma', 'ninguem'] LOOP
    PERFORM pg_temp.igual(x || ' lê', pg_temp.ler(pg_temp.id(x), pg_temp.id('loja')) ->> 'erro', '42501:sem_permissao_na_loja');
  END LOOP;
  PERFORM pg_temp.igual('não existe', pg_temp.ler(pg_temp.id('dona'), gen_random_uuid()) ->> 'erro', '42501:sem_permissao_na_loja');
  PERFORM pg_temp.igual('sem estabelecimento', pg_temp.ler(pg_temp.id('dona'), NULL) ->> 'erro', '42501:sem_permissao_na_loja');
  PERFORM pg_temp.igual('a de fora só vê o dela', pg_temp.linhas(pg_temp.ler(pg_temp.id('dona_de_fora'), pg_temp.id('fora'))), 'saiu Estranho manager> por=Dona De Fora');
  FOREACH x IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    PERFORM pg_temp.igual(x || ' executa', concat_ws(' ', has_function_privilege(x, 'public.brizu_historico_da_equipe(uuid,uuid,timestamptz,uuid)', 'EXECUTE'),
      has_function_privilege(x, 'private.brizu_quem_no_historico(uuid,uuid)', 'EXECUTE')), 'f f');
  END LOOP;
  -- a sócia rebaixada perde na leitura seguinte
  UPDATE public.shop_members SET role = 'admin' WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('socia');
  PERFORM pg_temp.igual('sócia rebaixada', pg_temp.ler(pg_temp.id('socia'), pg_temp.id('loja')) ->> 'erro', '42501:sem_permissao_na_loja');
  DELETE FROM public.platform_audit_log WHERE target_shop_id = pg_temp.id('loja');
END $$;

-- 3. a posse que passou é uma linha só. A saída de outra pessoa na mesma hora continua aparecendo
DO $$
DECLARE r jsonb;
BEGIN
  UPDATE public.shops SET owner_id = pg_temp.id('nova') WHERE id = pg_temp.id('loja');
  r := pg_temp.ler(pg_temp.id('nova'), pg_temp.id('loja'));
  PERFORM pg_temp.igual('posse, por gatilho', pg_temp.linhas(r), 'posse_passou Nova antes=Dona por=<sem_autor>');
  UPDATE public.shop_members SET role = 'owner' WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('socia');
  DELETE FROM public.platform_audit_log WHERE target_shop_id = pg_temp.id('loja');
  PERFORM pg_temp.registra(1, 'equipe.posse_passou', 'nova', 'nova', jsonb_build_object('dona_anterior', pg_temp.id('plataforma'))),
          pg_temp.registra(1, 'equipe.saiu', 'nova', 'plataforma', '{"papel": "owner"}'),
          pg_temp.registra(1, 'equipe.papel_mudou', 'nova', 'nova', '{"de": "admin", "para": "owner"}'),
          pg_temp.registra(1, 'equipe.entrou', 'nova', 'nova', '{"papel": "owner"}'),
          pg_temp.registra(2, 'equipe.saiu', 'nova', 'plataforma', '{"papel": "owner"}'),
          pg_temp.registra(2, 'equipe.papel_mudou', 'nova', 'nova', '{"de": "admin", "para": "owner"}');
  PERFORM pg_temp.igual('posse: quantas', (SELECT count(*) || ' ' || count(*) FILTER (WHERE i ->> 'acao' = 'posse_passou') FROM jsonb_array_elements(pg_temp.ler(pg_temp.id('nova'), pg_temp.id('loja')) -> 'itens') i), '3 1');
  r := pg_temp.ler(pg_temp.id('nova'), pg_temp.id('loja'));
  PERFORM pg_temp.igual('quem assumiu é dito pelo nome, e a plataforma como Brizu', (SELECT pg_temp.quem(i -> 'dona_anterior') || ' ' || pg_temp.quem(i -> 'por') FROM jsonb_array_elements(r -> 'itens') i WHERE i ->> 'acao' = 'posse_passou'), '<brizu> Nova');
  DELETE FROM public.platform_audit_log WHERE target_shop_id = pg_temp.id('loja');
  PERFORM pg_temp.registra(1, 'equipe.posse_passou', 'nova', 'nova', jsonb_build_object('dona_anterior', pg_temp.id('dona'))),
          pg_temp.registra(1, 'equipe.saiu', 'nova', 'estranho', '{"papel": "owner"}'),
          pg_temp.registra(1, 'equipe.saiu', 'nova', 'dona', '{"papel": "manager"}'),
          pg_temp.registra(1, 'equipe.entrou', 'nova', 'nova', '{"papel": "manager"}');
  PERFORM pg_temp.igual('o que a posse não explica aparece', jsonb_array_length(pg_temp.ler(pg_temp.id('nova'), pg_temp.id('loja')) -> 'itens')::text, '4');
  DELETE FROM public.platform_audit_log WHERE target_shop_id = pg_temp.id('loja');
END $$;

-- 4. quem é da plataforma E da equipe aparece pelo nome
DO $$
BEGIN
  PERFORM pg_temp.registra(1, 'equipe.saiu', 'plataforma', 'estranho', '{"papel": "manager"}');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), pg_temp.id('plataforma'), 'manager');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.igual('da equipe e da plataforma', pg_temp.linhas(pg_temp.ler(pg_temp.id('nova'), pg_temp.id('loja'))), 'saiu Estranho manager> por=Plataforma');
  -- e, sócia, lê como qualquer sócia: o que não dá leitura é só ser da plataforma
  PERFORM pg_temp.igual('da plataforma e gerente', pg_temp.ler(pg_temp.id('plataforma'), pg_temp.id('loja')) ->> 'erro', '42501:sem_permissao_na_loja');
  UPDATE public.shop_members SET role = 'owner' WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('plataforma');
  PERFORM pg_temp.igual('da plataforma e sócia', pg_temp.ler(pg_temp.id('plataforma'), pg_temp.id('loja')) ->> 'erro', NULL);
  DELETE FROM public.platform_audit_log WHERE target_shop_id = pg_temp.id('loja');
END $$;

-- 5. páginas de 20: 41 mudanças na mesma hora, sem repetir nem pular
DO $$
DECLARE r jsonb; v_ids text[] := '{}'; v_tamanhos text := '';
BEGIN
  PERFORM pg_temp.registra(1, 'equipe.saiu', 'nova', 'estranho', '{"papel": "manager"}') FROM generate_series(1, 41);
  r := pg_temp.ler(pg_temp.id('nova'), pg_temp.id('loja'));
  LOOP
    v_tamanhos := v_tamanhos || ' ' || jsonb_array_length(r -> 'itens');
    v_ids := v_ids || ARRAY(SELECT i ->> 'id' FROM jsonb_array_elements(r -> 'itens') i);
    EXIT WHEN r ->> 'proximo' IS NULL OR cardinality(v_ids) > 100;
    r := pg_temp.ler(pg_temp.id('nova'), pg_temp.id('loja'), (r #>> '{proximo,antes_de}')::timestamptz, (r #>> '{proximo,antes_do_id}')::uuid);
  END LOOP;
  PERFORM pg_temp.igual('páginas', v_tamanhos, ' 20 20 1');
  PERFORM pg_temp.igual('sem repetir', (SELECT count(DISTINCT x)::text FROM unnest(v_ids) x), '41');
  DELETE FROM public.platform_audit_log WHERE target_shop_id = pg_temp.id('loja');
  PERFORM pg_temp.registra(1, 'equipe.saiu', 'nova', 'estranho', '{"papel": "manager"}') FROM generate_series(1, 20);
  PERFORM pg_temp.igual('vinte certas não prometem outra página', pg_temp.ler(pg_temp.id('nova'), pg_temp.id('loja')) ->> 'proximo', NULL);
  PERFORM pg_temp.igual('cursor pela metade', pg_temp.ler(pg_temp.id('nova'), pg_temp.id('loja'), now()) ->> 'erro', '22023:cursor_invalido');
  DELETE FROM public.platform_audit_log WHERE target_shop_id = pg_temp.id('loja');
END $$;

-- 6. desde quando: a última vez que o registro passou a valer, ou a criação do estabelecimento; sem a marca, não se inventa
DO $$
DECLARE r jsonb;
BEGIN
  DELETE FROM public.platform_audit_log WHERE action = 'equipe.historico_comecou';
  r := pg_temp.ler(pg_temp.id('nova'), pg_temp.id('loja'));
  PERFORM pg_temp.igual('sem a marca', r::text, '{"itens": [], "proximo": null, "comecou_em": null}');
  INSERT INTO public.platform_audit_log (action, created_at) VALUES ('equipe.historico_comecou', now() - interval '9 days'), ('equipe.historico_comecou', now() - interval '3 days');
  -- a marca é do banco inteiro: uma linha com estabelecimento não vale
  PERFORM pg_temp.registra(-1, 'equipe.historico_comecou', NULL, NULL, '{}', 'fora'), pg_temp.registra(-1, 'equipe.historico_comecou', NULL, NULL, '{}');
  PERFORM pg_temp.registra(-24 * 5, 'equipe.saiu', 'nova', 'estranho', '{"papel": "manager"}'), pg_temp.registra(-24, 'equipe.saiu', 'nova', 'recepcao', '{"papel": "manager"}');
  r := pg_temp.ler(pg_temp.id('nova'), pg_temp.id('loja'));
  PERFORM pg_temp.igual('a última marca', ((r ->> 'comecou_em')::timestamptz = now() - interval '3 days')::text, 'true');
  PERFORM pg_temp.igual('nada de antes da data dita', pg_temp.linhas(r), 'saiu Recepcao manager> por=Nova');
  PERFORM pg_temp.igual('estabelecimento mais novo que a marca', ((pg_temp.ler(pg_temp.id('dona'), pg_temp.id('vazia')) ->> 'comecou_em')::timestamptz = now() + interval '1 day')::text, 'true');
END $$;

ROLLBACK;
