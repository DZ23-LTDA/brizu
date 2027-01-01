-- PLANO-BRIZU R63 (migração 20261124003146): comissões somadas e pagas no banco.
-- Roda numa transação e DESFAZ tudo, como supabase_admin (a prova por papel precisa de uma
-- sessão authenticator: com session_user = postgres, is_shop_primary_owner libera tudo).
--
-- Semente: a profissional Ana com 1.200 pendentes, 1.100 pagas e 3 canceladas (mais que as
-- 1.000 linhas em que a API corta e que os 500 e 200 das telas antigas), com datas repetidas
-- para o cursor ter de desempatar pelo id; a colega Bia com 5; outra loja com 7.
-- Prova: resumo, somas do profissional e lista em páginas iguais à soma direta; quem não pode
-- é recusado; "pagar todas" paga exatamente o confirmado, uma vez, e recusa inteiro se a
-- conta mudou.
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

-- desde a 20261124003555 a API só paga por brizu_pagar_comissoes, que chama esta por dentro. Aqui ela ganha permissão, até o ROLLBACK, para
-- provar as regras dela
GRANT EXECUTE ON FUNCTION private.brizu_comissoes_pagar_todas(uuid, uuid, timestamptz, bigint, bigint) TO authenticated;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE esperado (chave text PRIMARY KEY, valor bigint NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE foto (dado jsonb NOT NULL) ON COMMIT DROP;
GRANT SELECT ON ids, esperado TO PUBLIC;
GRANT SELECT, INSERT, DELETE ON foto TO PUBLIC;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.val(_chave text) RETURNS bigint LANGUAGE sql STABLE AS
  $f$ SELECT e.valor FROM esperado e WHERE e.chave = _chave $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio anyelement, _certo anyelement) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo;
  END IF;
END $f$;
CREATE FUNCTION pg_temp.recusa(_q text, _codigo text, _mensagem text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE _q;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = _codigo AND SQLERRM LIKE _mensagem THEN RETURN; END IF;
    RAISE EXCEPTION 'FALHOU: recusa errada (% %) em: %', SQLSTATE, SQLERRM, _q;
  END;
  RAISE EXCEPTION 'FALHOU: devia recusar (%): %', _codigo, _q;
END $f$;
-- quem pede, como a API
CREATE FUNCTION pg_temp.sou(_nome text) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', (SELECT i.id FROM ids i WHERE i.nome = _nome))::text, true)
$f$;
-- percorre todas as páginas da lista e devolve quantas vieram, quantas distintas e a soma
CREATE FUNCTION pg_temp.percorrer(_prof uuid, _situacao text, _limite int,
                                  OUT vieram bigint, OUT distintas bigint, OUT soma bigint, OUT paginas int)
LANGUAGE plpgsql AS $f$
DECLARE r jsonb; v_de timestamptz; v_id uuid; v_ids uuid[] := '{}'; v_antes text := NULL;
BEGIN
  soma := 0; paginas := 0;
  LOOP
    r := public.brizu_comissoes_lista(pg_temp.id('loja'), _prof, _situacao, v_de, v_id, _limite);
    paginas := paginas + 1;
    v_ids := v_ids || ARRAY(SELECT (i->>'id')::uuid FROM jsonb_array_elements(r->'itens') i);
    soma := soma + (SELECT coalesce(sum((i->>'centavos')::bigint), 0) FROM jsonb_array_elements(r->'itens') i);
    EXIT WHEN r->'proximo' = 'null'::jsonb OR r->'proximo' IS NULL;
    IF jsonb_array_length(r->'itens') <> _limite THEN
      RAISE EXCEPTION 'FALHOU: página incompleta com próxima (% de %)', jsonb_array_length(r->'itens'), _limite;
    END IF;
    v_de := (r->'proximo'->>'antes_de')::timestamptz;
    v_id := (r->'proximo'->>'antes_id')::uuid;
    IF paginas > 200 THEN RAISE EXCEPTION 'FALHOU: a lista não termina'; END IF;
  END LOOP;
  vieram := cardinality(v_ids);
  distintas := (SELECT count(DISTINCT u) FROM unnest(v_ids) u);
END $f$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;

DO $monta$
DECLARE
  n text; v_loja uuid; v_loja_b uuid; v_ana uuid; v_bia uuid; v_prof_b uuid; v_servico uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona','socia','dona_b','gerente','recepcao','ana_conta','bia_conta','plataforma','solto'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
  END LOOP;
  INSERT INTO auth.users (id, email) SELECT i.id, 'prova-comissoes-' || i.id || '@teste.invalid' FROM ids i;
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('plataforma'), 'super_admin');
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Comissões A', 'prova-comissoes-a-' || replace(pg_temp.id('dona')::text, '-', ''),
          'active', now() + interval '10 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Comissões B', 'prova-comissoes-b-' || replace(pg_temp.id('dona_b')::text, '-', ''),
          'active', now() + interval '10 days', 'America/Sao_Paulo') RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('gerente'), 'manager'),
    (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('ana_conta'), 'professional'),
    (v_loja, pg_temp.id('bia_conta'), 'professional'), (v_loja_b, pg_temp.id('dona_b'), 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Ana', pg_temp.id('ana_conta')) RETURNING id INTO v_ana;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Bia', pg_temp.id('bia_conta')) RETURNING id INTO v_bia;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja_b, 'De B') RETURNING id INTO v_prof_b;
  -- valores todos diferentes: uma linha a menos muda a soma. Grupos de 7 com a MESMA data
  INSERT INTO public.commissions (shop_id, professional_id, amount, status, created_at)
  SELECT v_loja, v_ana, 10 + g * 0.01, 'pending', now() - interval '25 hours' - (g / 7) * interval '3 hours'
    FROM generate_series(1, 1200) g;
  INSERT INTO public.commissions (shop_id, professional_id, amount, status, paid_at, created_at)
  SELECT v_loja, v_ana, 20 + g * 0.01, 'paid', '2026-01-01T12:00:00Z', now() - interval '200 days' - (g / 7) * interval '3 hours'
    FROM generate_series(1, 1100) g;
  INSERT INTO public.commissions (shop_id, professional_id, amount, status)
  SELECT v_loja, v_ana, 999, 'canceled' FROM generate_series(1, 3);
  INSERT INTO public.commissions (shop_id, professional_id, amount, status, created_at)
  SELECT v_loja, v_bia, 33.33, 'pending', now() - interval '2 days' FROM generate_series(1, 5);
  INSERT INTO public.commissions (shop_id, professional_id, amount, status, created_at)
  SELECT v_loja_b, v_prof_b, 50, 'pending', now() - interval '2 days' FROM generate_series(1, 7);
  INSERT INTO public.services (shop_id, name) VALUES (v_loja, 'Corte Prova') RETURNING id INTO v_servico;
  -- a Bia também tem atendimento: a exclusão da loja inteira tem de passar com os dois
  INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_bia, v_servico, now() - interval '2 days', now() - interval '47 hours', 'completed', 100);
  INSERT INTO ids VALUES ('loja', v_loja), ('loja_b', v_loja_b), ('ana', v_ana), ('bia', v_bia), ('prof_b', v_prof_b);
  -- a referência: soma direta, na tabela, sem passar pelas rotinas
  INSERT INTO esperado
  SELECT 'pendente_ana', sum(round(amount * 100)) FROM public.commissions WHERE professional_id = v_ana AND status = 'pending'
  UNION ALL SELECT 'pago_ana', sum(round(amount * 100)) FROM public.commissions WHERE professional_id = v_ana AND status = 'paid'
  UNION ALL SELECT 'pendente_loja', sum(round(amount * 100)) FROM public.commissions WHERE shop_id = v_loja AND status = 'pending';
  INSERT INTO esperado
  SELECT 'ultimos_10', coalesce(sum(round(amount * 100)), 0) FROM public.commissions
   WHERE professional_id = v_ana AND status = 'pending' AND created_at >= now() - interval '10 days'
  UNION ALL
  SELECT 'mes', coalesce(sum(round(amount * 100)), 0) FROM public.commissions
   WHERE professional_id = v_ana AND status IN ('pending', 'paid')
     AND to_char(created_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') = to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM');
  SET LOCAL session_replication_role = origin;
END $monta$;

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

-- 1) a dona: resumo igual à soma direta, acima de 1.000 linhas
SELECT pg_temp.sou('dona');
DO $resumo$
DECLARE r jsonb := public.brizu_comissoes_resumo(pg_temp.id('loja')); a jsonb;
BEGIN
  PERFORM pg_temp.igual('total pendente da loja', (r->>'pendente_centavos')::bigint, pg_temp.val('pendente_loja'));
  PERFORM pg_temp.igual('profissionais no resumo', jsonb_array_length(r->'profissionais'), 2);
  a := r->'profissionais'->0; -- maior pendência primeiro
  PERFORM pg_temp.igual('primeira', a->>'nome', 'Ana');
  PERFORM pg_temp.igual('pendentes da Ana', (a->>'pendentes')::int, 1200);
  PERFORM pg_temp.igual('valor pendente da Ana', (a->>'pendente_centavos')::bigint, pg_temp.val('pendente_ana'));
  PERFORM pg_temp.igual('pagas da Ana', (a->>'pagas')::int, 1100);
  PERFORM pg_temp.igual('valor pago da Ana', (a->>'pago_centavos')::bigint, pg_temp.val('pago_ana'));
END $resumo$;

-- a sócia (membro owner) vê o mesmo que a dona, na rotina e na tabela
SELECT pg_temp.sou('socia');
SELECT pg_temp.igual('total da sócia', (public.brizu_comissoes_resumo(pg_temp.id('loja'))->>'pendente_centavos')::bigint, pg_temp.val('pendente_loja'));
SELECT pg_temp.igual('a sócia lê a tabela', (SELECT count(*) FROM public.commissions WHERE shop_id = pg_temp.id('loja')), 2308::bigint);
SELECT pg_temp.sou('dona');

-- 2) a lista em páginas traz todas, uma vez cada, e soma o mesmo que o resumo
DO $lista$
DECLARE r record; p jsonb;
BEGIN
  SELECT * INTO r FROM pg_temp.percorrer(pg_temp.id('ana'), 'pending', 50);
  PERFORM pg_temp.igual('pendentes na lista', r.vieram, 1200::bigint);
  PERFORM pg_temp.igual('pendentes distintas', r.distintas, 1200::bigint);
  PERFORM pg_temp.igual('soma da lista', r.soma, pg_temp.val('pendente_ana'));
  PERFORM pg_temp.igual('páginas (a última cheia não promete outra)', r.paginas, 24);
  SELECT * INTO r FROM pg_temp.percorrer(pg_temp.id('ana'), 'paid', 100);
  PERFORM pg_temp.igual('pagas na lista', r.distintas, 1100::bigint);
  PERFORM pg_temp.igual('soma das pagas', r.soma, pg_temp.val('pago_ana'));
  -- dia no fuso da loja (12:00 UTC = 09:00 em São Paulo)
  p := public.brizu_comissoes_lista(pg_temp.id('loja'), pg_temp.id('ana'), 'paid', NULL, NULL, 1);
  PERFORM pg_temp.igual('paga em', p->'itens'->0->>'paga_em', '01/01/2026 09:00');
  -- profissional de outra loja, pela dona desta: nada
  p := public.brizu_comissoes_lista(pg_temp.id('loja'), pg_temp.id('prof_b'));
  PERFORM pg_temp.igual('profissional de outra loja', jsonb_array_length(p->'itens'), 0);
END $lista$;
SELECT pg_temp.recusa(format('SELECT public.brizu_comissoes_lista(%L, %L, %L)', pg_temp.id('loja'), pg_temp.id('ana'), 'canceled'), '22023', 'comissoes:%');
SELECT pg_temp.recusa(format('SELECT public.brizu_comissoes_lista(%L, %L, NULL, now())', pg_temp.id('loja'), pg_temp.id('ana')), '22023', 'comissoes:%');
SELECT pg_temp.recusa(format('SELECT public.brizu_comissoes_lista(%L, %L, NULL, NULL, NULL, 101)', pg_temp.id('loja'), pg_temp.id('ana')), '22023', 'comissoes:%');

-- 3) o profissional: só as próprias, inteiras
SELECT pg_temp.sou('ana_conta');
DO $ana$
DECLARE m jsonb := public.brizu_comissoes_minhas(pg_temp.id('loja')); r record;
BEGIN
  PERFORM pg_temp.igual('minhas pendentes', (m->>'pendentes')::int, 1200);
  PERFORM pg_temp.igual('meu pendente', (m->>'pendente_centavos')::bigint, pg_temp.val('pendente_ana'));
  PERFORM pg_temp.igual('minhas pagas', (m->>'pagas')::int, 1100);
  PERFORM pg_temp.igual('meu pago', (m->>'pago_centavos')::bigint, pg_temp.val('pago_ana'));
  SELECT * INTO r FROM pg_temp.percorrer(NULL, NULL, 100);
  PERFORM pg_temp.igual('meu histórico (com as canceladas)', r.distintas, 2303::bigint);
  -- últimos N dias (a Sofia): as pendentes vão de 25 horas para trás, de 3 em 3 horas,
  -- e nenhuma cai na borda dos 10 dias
  PERFORM pg_temp.igual('meus últimos 10 dias', (public.brizu_comissoes_minhas(pg_temp.id('loja'), 10)->>'pendente_centavos')::bigint, pg_temp.val('ultimos_10'));
  PERFORM pg_temp.igual('10 dias não mexem no mês', public.brizu_comissoes_minhas(pg_temp.id('loja'), 10)->'mes_centavos', m->'mes_centavos');
  PERFORM pg_temp.igual('meu mês corrente', (m->>'mes_centavos')::bigint, pg_temp.val('mes'));
  PERFORM pg_temp.recusa(format('SELECT public.brizu_comissoes_minhas(%L, 0)', pg_temp.id('loja')), '22023', 'comissoes:%');
  -- outra loja: não tem ficha lá
  PERFORM pg_temp.igual('em outra loja', (public.brizu_comissoes_minhas(pg_temp.id('loja_b'))->>'pendentes')::int, 0);
END $ana$;
SELECT pg_temp.sou('bia_conta');
SELECT pg_temp.igual('pendentes da Bia', (public.brizu_comissoes_minhas(pg_temp.id('loja'))->>'pendentes')::int, 5);

-- 4) quem não é a dona não lê o resumo, não lê a lista de outro e não paga
DO $papeis$
DECLARE quem text; v_ate timestamptz := statement_timestamp();
BEGIN
  FOREACH quem IN ARRAY ARRAY['gerente','recepcao','ana_conta','bia_conta','dona_b','plataforma','solto'] LOOP
    PERFORM pg_temp.sou(quem);
    PERFORM pg_temp.recusa(format('SELECT public.brizu_comissoes_resumo(%L)', pg_temp.id('loja')), '42501', 'comissoes:%');
    PERFORM pg_temp.recusa(format('SELECT public.brizu_comissoes_lista(%L, %L)', pg_temp.id('loja'), pg_temp.id('ana')), '42501', 'comissoes:%');
    PERFORM pg_temp.recusa(format('SELECT private.brizu_comissoes_pagar_todas(%L, %L, %L, 1200, %s)',
      pg_temp.id('loja'), pg_temp.id('ana'), v_ate, pg_temp.val('pendente_ana')), '42501', 'comissoes:%');
  END LOOP;
  -- sem ficha na loja: tudo zero e lista vazia, sem dado de ninguém
  PERFORM pg_temp.sou('gerente');
  PERFORM pg_temp.igual('minhas, sem ficha', (public.brizu_comissoes_minhas(pg_temp.id('loja'))->>'pendente_centavos')::bigint, 0::bigint);
  PERFORM pg_temp.igual('lista, sem ficha', jsonb_array_length(public.brizu_comissoes_lista(pg_temp.id('loja'))->'itens'), 0);
END $papeis$;
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SELECT pg_temp.recusa(format('SELECT public.brizu_comissoes_minhas(%L)', pg_temp.id('loja')), '42501', 'comissoes:%');
SET LOCAL ROLE anon;
SELECT pg_temp.recusa(format('SELECT public.brizu_comissoes_resumo(%L)', pg_temp.id('loja')), '42501', 'permission denied%');
SELECT pg_temp.recusa(format('SELECT private.brizu_comissoes_pagar_todas(%L, %L, now(), 1, 1)', pg_temp.id('loja'), pg_temp.id('ana')), '42501', 'permission denied%');
SET LOCAL ROLE authenticated;

-- 5) pagar todas: a dona tira a foto; nasce uma comissão depois; a conta errada recusa inteiro
SELECT pg_temp.sou('dona');
INSERT INTO foto SELECT public.brizu_comissoes_resumo(pg_temp.id('loja'));
RESET ROLE;
RESET SESSION AUTHORIZATION;
INSERT INTO public.commissions (shop_id, professional_id, amount, status, created_at)
VALUES (pg_temp.id('loja'), pg_temp.id('ana'), 77.77, 'pending', clock_timestamp());
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT pg_temp.sou('dona');
DO $recusas$
DECLARE v_ate text := (SELECT dado->>'ate' FROM foto); v_total bigint := pg_temp.val('pendente_ana');
        q text := 'SELECT private.brizu_comissoes_pagar_todas(%L, %L, %L, %s, %s)';
BEGIN
  PERFORM pg_temp.recusa(format(q, pg_temp.id('loja'), pg_temp.id('ana'), v_ate, 1199, v_total), 'P0001', 'comissoes_mudaram');
  PERFORM pg_temp.recusa(format(q, pg_temp.id('loja'), pg_temp.id('ana'), v_ate, 1200, v_total - 1), 'P0001', 'comissoes_mudaram');
  PERFORM pg_temp.recusa(format(q, pg_temp.id('loja'), pg_temp.id('prof_b'), v_ate, 7, 35000), 'P0001', 'comissoes_mudaram');
  PERFORM pg_temp.recusa(format(q, pg_temp.id('loja'), pg_temp.id('ana'), now() + interval '1 hour', 1200, v_total), '22023', 'comissoes:%');
  PERFORM pg_temp.recusa(format(q, pg_temp.id('loja'), pg_temp.id('ana'), v_ate, 0, 0), '22023', 'comissoes:%');
  PERFORM pg_temp.igual('nada foi pago nas recusas',
    (SELECT (x->>'pendentes')::int FROM jsonb_array_elements(public.brizu_comissoes_resumo(pg_temp.id('loja'))->'profissionais') x
      WHERE x->>'nome' = 'Ana'), 1201);
END $recusas$;
-- comissão gravada numa transação que começou ANTES da foto e só confirmou depois: tem data
-- anterior à foto e não estava na conta. O instante sozinho a pagaria calado; aqui recusa tudo
RESET ROLE;
RESET SESSION AUTHORIZATION;
INSERT INTO public.commissions (shop_id, professional_id, amount, status, created_at)
SELECT pg_temp.id('loja'), pg_temp.id('ana'), 55.55, 'pending', (dado->>'ate')::timestamptz - interval '1 second' FROM foto;
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT pg_temp.sou('dona');
SELECT pg_temp.recusa(format('SELECT private.brizu_comissoes_pagar_todas(%L, %L, %L, 1200, %s)',
  pg_temp.id('loja'), pg_temp.id('ana'), (SELECT dado->>'ate' FROM foto), pg_temp.val('pendente_ana')), 'P0001', 'comissoes_mudaram');
RESET ROLE;
RESET SESSION AUTHORIZATION;
DELETE FROM public.commissions WHERE professional_id = pg_temp.id('ana') AND amount = 55.55;
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT pg_temp.sou('dona');

-- o pagamento certo: exatamente as 1.200 da foto; a nova fica; o segundo clique é recusado
DO $paga$
DECLARE v_ate timestamptz := (SELECT (dado->>'ate')::timestamptz FROM foto); r jsonb;
BEGIN
  r := private.brizu_comissoes_pagar_todas(pg_temp.id('loja'), pg_temp.id('ana'), v_ate, 1200, pg_temp.val('pendente_ana'));
  PERFORM pg_temp.igual('pagas', (r->>'pagas')::int, 1200);
  PERFORM pg_temp.igual('total pago', (r->>'total_centavos')::bigint, pg_temp.val('pendente_ana'));
  PERFORM pg_temp.recusa(format('SELECT private.brizu_comissoes_pagar_todas(%L, %L, %L, 1200, %s)',
    pg_temp.id('loja'), pg_temp.id('ana'), v_ate, pg_temp.val('pendente_ana')), 'P0001', 'comissoes_mudaram');
END $paga$;

RESET ROLE;
RESET SESSION AUTHORIZATION;
DO $estado$
BEGIN
  PERFORM pg_temp.igual('pendente da Ana depois', (SELECT array_agg(amount) FROM public.commissions
    WHERE professional_id = pg_temp.id('ana') AND status = 'pending'), ARRAY[77.77]::numeric[]);
  PERFORM pg_temp.igual('pagas antigas mantêm a data', (SELECT count(*) FROM public.commissions
    WHERE professional_id = pg_temp.id('ana') AND status = 'paid' AND paid_at = '2026-01-01T12:00:00Z'), 1100::bigint);
  PERFORM pg_temp.igual('canceladas intactas', (SELECT count(*) FROM public.commissions
    WHERE professional_id = pg_temp.id('ana') AND status = 'canceled'), 3::bigint);
  PERFORM pg_temp.igual('Bia intacta', (SELECT count(*) FROM public.commissions
    WHERE professional_id = pg_temp.id('bia') AND status = 'pending'), 5::bigint);
  PERFORM pg_temp.igual('outra loja intacta', (SELECT count(*) FROM public.commissions
    WHERE shop_id = pg_temp.id('loja_b') AND status = 'pending'), 7::bigint);
END $estado$;

-- 6) loja em modo de leitura: lê, mas não paga
UPDATE public.shops SET plan_status = 'canceled', trial_ends_at = now() - interval '400 days' WHERE id = pg_temp.id('loja');
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT pg_temp.sou('dona');
DO $leitura$
DECLARE r jsonb := public.brizu_comissoes_resumo(pg_temp.id('loja'));
BEGIN
  PERFORM pg_temp.igual('a loja ficou só leitura', public.dz23_can_write(pg_temp.id('loja')), false);
  PERFORM pg_temp.recusa(format('SELECT private.brizu_comissoes_pagar_todas(%L, %L, %L, 1, 7777)',
    pg_temp.id('loja'), pg_temp.id('ana'), r->>'ate'), '42501', 'shop_read_only');
END $leitura$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- 7) profissional com comissão não se apaga pela API; sem histórico, sim; a loja inteira, sim
UPDATE public.shops SET plan_status = 'active' WHERE id = pg_temp.id('loja');
INSERT INTO public.professionals (id, shop_id, name) VALUES ('00000000-0000-4000-8000-0000000314c1', pg_temp.id('loja'), 'Sem histórico');
INSERT INTO public.professionals (id, shop_id, name) VALUES ('00000000-0000-4000-8000-0000000314c2', pg_temp.id('loja'), 'Só comissão paga');
INSERT INTO public.commissions (shop_id, professional_id, amount, status, paid_at)
VALUES (pg_temp.id('loja'), '00000000-0000-4000-8000-0000000314c2', 10, 'paid', now());
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT pg_temp.sou('dona');
SELECT pg_temp.recusa(format('DELETE FROM public.professionals WHERE id = %L', pg_temp.id('bia')), '23503', 'Este profissional tem atendimentos ou comissões%');
-- comissão já paga e nenhum atendimento: o histórico de pagamento também não se apaga
SELECT pg_temp.recusa('DELETE FROM public.professionals WHERE id = ''00000000-0000-4000-8000-0000000314c2''', '23503', 'Este profissional tem atendimentos ou comissões%');
DO $apaga$
DECLARE n int;
BEGIN
  DELETE FROM public.professionals WHERE id = '00000000-0000-4000-8000-0000000314c1';
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM pg_temp.igual('sem histórico apaga', n, 1);
END $apaga$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
DELETE FROM public.shops WHERE id = pg_temp.id('loja');
SELECT pg_temp.igual('a loja inteira sai com as comissões', (SELECT count(*) FROM public.commissions WHERE shop_id = pg_temp.id('loja')), 0::bigint);

DO $fim$ BEGIN RAISE NOTICE 'comissoes-somadas-no-banco: OK'; END $fim$;
ROLLBACK;
