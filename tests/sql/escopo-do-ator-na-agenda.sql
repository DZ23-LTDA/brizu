-- brizu_escopo_do_ator_na_agenda (migração 20261124002985): o wrapper que deixa o servidor perguntar à
-- MESMA regra da escrita (lock_appointment_actor_scope).
--   operator: dona, owner, admin, manager, reception e super_admin da plataforma;
--   professional: só o profissional ATIVO, membro 'professional', na PRÓPRIA agenda;
--   NULL (sem direito): colega, profissional inativo, ex-membro, usuário sem vínculo, outra loja,
--     profissional de outra loja, argumento nulo, loja ou profissional inexistente;
--   só service_role executa (anon, authenticated e PUBLIC não);
--   um erro que não é "sem direito" continua erro (não vira NULL).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text) TO PUBLIC;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;

DO $$
DECLARE
  u record; v_loja uuid; v_loja_b uuid; v_dona uuid := gen_random_uuid(); v_dona_b uuid := gen_random_uuid();
  v_ana uuid := gen_random_uuid(); v_beto uuid := gen_random_uuid(); v_caio uuid := gen_random_uuid();
  v_eva uuid := gen_random_uuid(); v_dora uuid := gen_random_uuid(); v_nada uuid := gen_random_uuid();
  v_super uuid := gen_random_uuid();
  v_p_ana uuid; v_p_beto uuid; v_p_caio uuid; v_p_eva uuid; v_p_dora uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT x, 'prova-escopo-' || x || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_dona_b, v_ana, v_beto, v_caio, v_eva, v_dora, v_nada, v_super]) AS x;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova escopo A', 'prova-esc-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova escopo B', 'prova-esc-b-' || replace(v_dona_b::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja_b;
  -- um membro de cada papel de operação, cada um com seu usuário
  FOR u IN SELECT * FROM (VALUES ('owner'), ('admin'), ('manager'), ('reception')) AS t(papel) LOOP
    DECLARE v_u uuid := gen_random_uuid();
    BEGIN
      INSERT INTO auth.users (id, email) VALUES (v_u, 'prova-escopo-' || u.papel || '-' || v_u || '@teste.invalid');
      INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_u, u.papel::public.member_role);
      INSERT INTO ids VALUES (u.papel, v_u);
    END;
  END LOOP;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_ana, 'professional'), (v_loja, v_beto, 'professional'), (v_loja, v_caio, 'professional'),
    (v_loja_b, v_dora, 'professional');
  INSERT INTO public.user_roles (user_id, role) VALUES (v_super, 'super_admin');
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_ana, true) RETURNING id INTO v_p_ana;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Beto', v_beto, true) RETURNING id INTO v_p_beto;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Caio', v_caio, false) RETURNING id INTO v_p_caio;
  -- Eva saiu da equipe: cadastro de profissional ativo, sem vínculo de membro
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Eva', v_eva, true) RETURNING id INTO v_p_eva;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja_b, 'Dora', v_dora, true) RETURNING id INTO v_p_dora;
  INSERT INTO ids VALUES ('loja', v_loja), ('loja_b', v_loja_b), ('dona', v_dona), ('dona_b', v_dona_b),
    ('ana', v_ana), ('beto', v_beto), ('caio', v_caio), ('eva', v_eva), ('dora', v_dora), ('nada', v_nada),
    ('super', v_super), ('p_ana', v_p_ana), ('p_beto', v_p_beto), ('p_caio', v_p_caio), ('p_eva', v_p_eva),
    ('p_dora', v_p_dora);
  SET LOCAL session_replication_role = origin;
END $$;

CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(text) TO PUBLIC;

-- como o servidor chama: service_role, sem sessão de usuário
SET LOCAL ROLE service_role;

DO $$
DECLARE c record; r text;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('dona',      'loja', 'p_ana',  'operator',     'a dona'),
    ('owner',     'loja', 'p_ana',  'operator',     'o membro owner'),
    ('admin',     'loja', 'p_ana',  'operator',     'o membro admin'),
    ('manager',   'loja', 'p_ana',  'operator',     'o membro manager'),
    ('reception', 'loja', 'p_beto', 'operator',     'a recepção, em qualquer profissional'),
    ('super',     'loja', 'p_ana',  'operator',     'o super_admin (a regra da escrita o aceita)'),
    ('ana',       'loja', 'p_ana',  'professional', 'a Ana na própria agenda'),
    ('ana',       'loja', 'p_beto', NULL,           'a Ana na agenda do Beto'),
    ('beto',      'loja', 'p_ana',  NULL,           'o Beto na agenda da Ana'),
    ('caio',      'loja', 'p_caio', NULL,           'o profissional inativo'),
    ('eva',       'loja', 'p_eva',  NULL,           'o ex-membro'),
    ('nada',      'loja', 'p_ana',  NULL,           'quem não tem vínculo'),
    ('dona_b',    'loja', 'p_ana',  NULL,           'a dona de outra loja'),
    ('dora',      'loja', 'p_ana',  NULL,           'o profissional de outra loja'),
    ('dona',      'loja_b', 'p_dora', NULL,         'a dona da A na loja B'),
    ('ana',       'loja_b', 'p_dora', NULL,         'a Ana na loja B')
  ) AS t(quem, loja, prof, esperado, descricao) LOOP
    r := public.brizu_escopo_do_ator_na_agenda(pg_temp.id(c.quem), pg_temp.id(c.loja), pg_temp.id(c.prof));
    PERFORM pg_temp.confere(r IS NOT DISTINCT FROM c.esperado,
      c.descricao || ': esperado ' || coalesce(c.esperado, 'NULL') || ', veio ' || coalesce(r, 'NULL'));
  END LOOP;
  -- argumento nulo, loja e profissional inexistentes: sem direito (nunca erro)
  PERFORM pg_temp.confere(public.brizu_escopo_do_ator_na_agenda(NULL, pg_temp.id('loja'), pg_temp.id('p_ana')) IS NULL, 'ator nulo');
  PERFORM pg_temp.confere(public.brizu_escopo_do_ator_na_agenda(pg_temp.id('dona'), NULL, pg_temp.id('p_ana')) IS NULL, 'loja nula');
  PERFORM pg_temp.confere(public.brizu_escopo_do_ator_na_agenda(pg_temp.id('dona'), pg_temp.id('loja'), NULL) IS NULL, 'profissional nulo');
  PERFORM pg_temp.confere(public.brizu_escopo_do_ator_na_agenda(pg_temp.id('dona'), gen_random_uuid(), pg_temp.id('p_ana')) IS NULL, 'loja inexistente');
  RAISE NOTICE 'OK: escopo do ator na agenda por papel';
END $$;

-- a dona NÃO vale para um profissional que não existe na loja? A regra da escrita aceita a dona com qualquer
-- id de profissional (ela só confere o ator): o wrapper repete a regra, não a contradiz
DO $$
BEGIN
  PERFORM pg_temp.confere(public.brizu_escopo_do_ator_na_agenda(pg_temp.id('dona'), pg_temp.id('loja'), gen_random_uuid()) = 'operator',
    'o wrapper repete a regra da escrita: a dona é operator mesmo com profissional inexistente');
END $$;

RESET ROLE;
DO $$
BEGIN
  PERFORM pg_temp.confere(has_function_privilege('service_role', 'public.brizu_escopo_do_ator_na_agenda(uuid, uuid, uuid)', 'EXECUTE'),
    'service_role executa o wrapper');
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.brizu_escopo_do_ator_na_agenda(uuid, uuid, uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.brizu_escopo_do_ator_na_agenda(uuid, uuid, uuid)', 'EXECUTE'),
    'anon e authenticated não executam o wrapper');
  PERFORM pg_temp.confere(NOT has_function_privilege('service_role', 'public.lock_appointment_actor_scope(uuid, uuid, uuid)', 'EXECUTE'),
    'a função original segue sem EXECUTE para service_role (só o wrapper foi aberto)');
END $$;

ROLLBACK;
