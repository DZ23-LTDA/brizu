-- PLANO-BRIZU 1.232 (migração 20261124003755): domínio próprio da vitrine, parte de banco.
-- Roda numa transação e DESFAZ tudo, como supabase_admin (a prova por papel precisa de uma sessão
-- authenticator). Prova: só a dona cadastra, vê e remove; uma loja não toca no domínio de outra;
-- só o servidor marca verificado, com o código certo; quem prova por último fica com o domínio;
-- plano de teste não tem o recurso; domínio do Brizu e formato inválido são recusados.
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE guardado (nome text PRIMARY KEY, valor jsonb) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
GRANT SELECT, INSERT ON guardado TO PUBLIC;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.confere(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo;
  END IF;
END $f$;
-- o erro do pedido feito por essa pessoa ('' = não recusou)
CREATE FUNCTION pg_temp.pede(_quem text, _q text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', (SELECT i.id FROM ids i WHERE i.nome = _quem))::text, true);
  BEGIN
    EXECUTE _q;
  EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE;
  END;
  RETURN '';
END $f$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;

DO $monta$
DECLARE n text; v_a uuid; v_b uuid; v_t uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona','dona_b','dona_teste','socia','admin','gerente','recepcao','profissional','cliente','estranho'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
  END LOOP;
  INSERT INTO auth.users (id, email) SELECT i.id, 'prova-dominio-' || i.id || '@teste.invalid' FROM ids i;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan, plan_status, trial_ends_at, marketplace_visible)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Domínio A', 'prova-dominio-a', 'pro', 'active', NULL, true) RETURNING id INTO v_a;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan, plan_status, trial_ends_at, marketplace_visible)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Domínio B', 'prova-dominio-b', 'pro', 'active', NULL, true) RETURNING id INTO v_b;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_teste'), 'Em teste', 'prova-dominio-t', 'trial', now() + interval '20 days') RETURNING id INTO v_t;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_a, pg_temp.id('dona'), 'owner'), (v_a, pg_temp.id('socia'), 'owner'), (v_a, pg_temp.id('admin'), 'admin'),
    (v_a, pg_temp.id('gerente'), 'manager'), (v_a, pg_temp.id('recepcao'), 'reception'),
    (v_a, pg_temp.id('profissional'), 'professional'), (v_b, pg_temp.id('dona_b'), 'owner'), (v_t, pg_temp.id('dona_teste'), 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO ids VALUES ('a', v_a), ('b', v_b), ('t', v_t);
  SET LOCAL session_replication_role = origin;
END $monta$;

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

DO $papeis$
DECLARE quem text;
  q_cad text := format('SELECT public.brizu_dominio_cadastrar(%L, %L)', pg_temp.id('a'), 'salao-prova.com.br');
  q_ver text := format('SELECT public.brizu_dominios_da_loja(%L)', pg_temp.id('a'));
BEGIN
  FOREACH quem IN ARRAY ARRAY['dona_b','admin','gerente','recepcao','profissional','cliente','estranho'] LOOP
    PERFORM pg_temp.confere(quem || ' cadastra', pg_temp.pede(quem, q_cad), '42501');
    PERFORM pg_temp.confere(quem || ' vê', pg_temp.pede(quem, q_ver), '42501');
  END LOOP;
  PERFORM pg_temp.confere('sócia vê', pg_temp.pede('socia', q_ver), '');
  PERFORM pg_temp.confere('sócia não cadastra', pg_temp.pede('socia', q_cad), '42501');
  PERFORM pg_temp.confere('dona cadastra', pg_temp.pede('dona', q_cad), '');
  PERFORM pg_temp.confere('teste não tem o recurso', pg_temp.pede('dona_teste',
    format('SELECT public.brizu_dominio_cadastrar(%L, %L)', pg_temp.id('t'), 'outro-prova.com.br')), 'P0001');
  FOREACH quem IN ARRAY ARRAY['brizu.com.br','www.brizu.com.br','loja.brizu.com.br','192.168.0.1','semponto','a.localhost','espaço.com','-a.com'] LOOP
    PERFORM pg_temp.confere('recusa ' || quem, pg_temp.pede('dona',
      format('SELECT public.brizu_dominio_cadastrar(%L, %L)', pg_temp.id('a'), quem)), '23514');
  END LOOP;
  PERFORM pg_temp.confere('segundo', pg_temp.pede('dona', format('SELECT public.brizu_dominio_cadastrar(%L, %L)', pg_temp.id('a'), 'dois.com')), '');
  PERFORM pg_temp.confere('terceiro', pg_temp.pede('dona', format('SELECT public.brizu_dominio_cadastrar(%L, %L)', pg_temp.id('a'), 'tres.com')), '');
  PERFORM pg_temp.confere('quarto', pg_temp.pede('dona', format('SELECT public.brizu_dominio_cadastrar(%L, %L)', pg_temp.id('a'), 'quatro.com')), '54000');
  PERFORM pg_temp.confere('B cadastra o mesmo, pendente', pg_temp.pede('dona_b',
    format('SELECT public.brizu_dominio_cadastrar(%L, %L)', pg_temp.id('b'), 'WWW.Salao-Prova.com.br.')), '');
  -- nem a dona marca verificado nem lê a tabela pela API
  PERFORM pg_temp.confere('dona não marca', pg_temp.pede('dona',
    'SELECT public.brizu_dominio_verificado(gen_random_uuid(), gen_random_uuid(), ''x'')'), '42501');
  PERFORM pg_temp.confere('tabela fechada', pg_temp.pede('dona', 'SELECT * FROM public.brizu_dominios'), '42501');
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id('dona'))::text, true);
  INSERT INTO guardado SELECT 'a', x FROM jsonb_array_elements(public.brizu_dominios_da_loja(pg_temp.id('a'))->'dominios') x
    WHERE x->>'dominio' = 'salao-prova.com.br';
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id('dona_b'))::text, true);
  INSERT INTO guardado SELECT 'b', x FROM jsonb_array_elements(public.brizu_dominios_da_loja(pg_temp.id('b'))->'dominios') x
    WHERE x->>'dominio' = 'salao-prova.com.br';
  PERFORM pg_temp.confere('sócia não remove', pg_temp.pede('socia', format('SELECT public.brizu_dominio_remover(%L, %L)',
    pg_temp.id('a'), (SELECT valor->>'id' FROM guardado WHERE nome = 'a'))), '42501');
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id('dona_b'))::text, true);
  PERFORM pg_temp.confere('B não remove o de A', (public.brizu_dominio_remover(pg_temp.id('b'),
    (SELECT (valor->>'id')::uuid FROM guardado WHERE nome = 'a')))::text, 'false');
END $papeis$;

SET LOCAL ROLE service_role;
DO $posse$
DECLARE a jsonb := (SELECT valor FROM guardado WHERE nome = 'a'); b jsonb := (SELECT valor FROM guardado WHERE nome = 'b');
BEGIN
  -- a chamada do servidor chega com o papel dele, não com o da última pessoa
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM pg_temp.confere('pendente não resolve', coalesce(public.brizu_dominio_resolver('salao-prova.com.br'), 'nada'), 'nada');
  PERFORM pg_temp.confere('código errado', public.brizu_dominio_verificado(pg_temp.id('dona'), (a->>'id')::uuid, b->>'codigo')::text, 'false');
  PERFORM pg_temp.confere('ator de outra loja', public.brizu_dominio_verificado(pg_temp.id('dona_b'), (a->>'id')::uuid, a->>'codigo')::text, 'false');
  PERFORM pg_temp.confere('A verifica', public.brizu_dominio_verificado(pg_temp.id('dona'), (a->>'id')::uuid, a->>'codigo')::text, 'true');
  PERFORM pg_temp.confere('resolve A', public.brizu_dominio_resolver('SALAO-PROVA.com.br.'), 'prova-dominio-a');
  PERFORM pg_temp.confere('B prova depois', public.brizu_dominio_verificado(pg_temp.id('dona_b'), (b->>'id')::uuid, b->>'codigo')::text, 'true');
  PERFORM pg_temp.confere('passa a ser de B', public.brizu_dominio_resolver('salao-prova.com.br'), 'prova-dominio-b');
  PERFORM pg_temp.confere('lista só com o provado, uma vez', (SELECT count(*)::text FROM unnest(public.brizu_dominios_conhecidos()) n WHERE n = 'salao-prova.com.br'), '1');
  PERFORM pg_temp.confere('desconhecido', coalesce(public.brizu_dominio_resolver('nada.com'), 'nada'), 'nada');
  PERFORM pg_temp.confere('A perdeu e não responde por ele', (SELECT count(*)::text FROM public.brizu_dominios_a_reconferir(10) r WHERE r.id = (a->>'id')::uuid), '0');
  PERFORM pg_temp.confere('www resolve o mesmo', public.brizu_dominio_resolver('www.salao-prova.com.br'), 'prova-dominio-b');
  PERFORM public.brizu_dominio_reconferido((b->>'id')::uuid, b->>'codigo', 'falhou');
  PERFORM public.brizu_dominio_reconferido((b->>'id')::uuid, b->>'codigo', 'falhou');
  PERFORM public.brizu_dominio_reconferido((b->>'id')::uuid, b->>'codigo', 'falhou');
  PERFORM public.brizu_dominio_reconferido((b->>'id')::uuid, b->>'codigo', 'sem_resposta');
  PERFORM pg_temp.confere('repetição junta conta uma falha só', public.brizu_dominio_resolver('salao-prova.com.br'), 'prova-dominio-b');
  PERFORM pg_temp.confere('falha volta para a fila', (SELECT count(*)::text FROM public.brizu_dominios_a_reconferir(10) r WHERE r.id = (b->>'id')::uuid), '1');
END $posse$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- falhas em rodadas separadas (a hora anterior é simulada): a terceira desliga, e o TXT de volta religa
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $falhas$
DECLARE b jsonb := (SELECT valor FROM guardado WHERE nome = 'b'); n int;
BEGIN
  FOR n IN 1..2 LOOP
    UPDATE public.brizu_dominios SET tentado_em = now() - interval '2 hours' WHERE id = (b->>'id')::uuid;
    PERFORM public.brizu_dominio_reconferido((b->>'id')::uuid, b->>'codigo', 'falhou');
  END LOOP;
  PERFORM pg_temp.confere('terceira falha desliga', public.brizu_dominio_resolver('salao-prova.com.br'), '');
  PERFORM public.brizu_dominio_reconferido((b->>'id')::uuid, b->>'codigo', 'ok');
  PERFORM pg_temp.confere('voltou o TXT, volta a responder', public.brizu_dominio_resolver('salao-prova.com.br'), 'prova-dominio-b');
END $falhas$;

-- quem fica de fora é configuração: incluir o plano da loja tira o recurso
INSERT INTO private.brizu_planos_sem_dominio (tier) VALUES ('pro');
SELECT pg_temp.confere('plano tirado por configuração', public.brizu_dominio_resolver('salao-prova.com.br'), '');
DELETE FROM private.brizu_planos_sem_dominio WHERE tier = 'pro';
-- sem conferência há mais de 7 dias, vitrine oculta, código vencido e plano vencido: nada responde
SET LOCAL session_replication_role = replica;
UPDATE public.brizu_dominios SET conferido_em = now() - interval '8 days' WHERE dominio = 'salao-prova.com.br' AND shop_id = pg_temp.id('b');
SELECT pg_temp.confere('conferência velha', public.brizu_dominio_resolver('salao-prova.com.br'), '');
UPDATE public.brizu_dominios SET conferido_em = now() WHERE dominio = 'salao-prova.com.br' AND shop_id = pg_temp.id('b');
UPDATE public.shops SET marketplace_visible = false WHERE id = pg_temp.id('b');
SELECT pg_temp.confere('vitrine oculta', public.brizu_dominio_resolver('salao-prova.com.br'), '');
UPDATE public.shops SET marketplace_visible = true WHERE id = pg_temp.id('b');
UPDATE public.brizu_dominios SET codigo_expira_em = now() - interval '1 minute' WHERE dominio = 'dois.com';
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT pg_temp.confere('código vencido', public.brizu_dominio_verificado(pg_temp.id('dona'), d.id, d.codigo)::text, 'false')
  FROM public.brizu_dominios d WHERE d.dominio = 'dois.com';
UPDATE public.shops SET plan_status = 'canceled', trial_ends_at = now() - interval '90 days' WHERE id = pg_temp.id('b');
SET LOCAL session_replication_role = origin;
SELECT pg_temp.confere('plano vencido', public.brizu_dominio_resolver('salao-prova.com.br'), '');

ROLLBACK;
