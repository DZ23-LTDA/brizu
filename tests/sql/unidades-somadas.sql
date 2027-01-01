-- PLANO-BRIZU 1.231 (migração 20261124003750): a dona vê somados os estabelecimentos dos quais é dona.
-- Roda numa transação e DESFAZ tudo, como supabase_admin (a prova por papel precisa de uma
-- sessão authenticator: com session_user = postgres, brizu_dona_da_loja libera quem pergunta).
--
-- A dona tem a loja A (dona) e a loja B (sócia, papel owner, plano vencido). Na loja C, de outra
-- pessoa, ela é gerente: C nunca entra. Prova: só as lojas dela, cada uma igual ao relatório da
-- própria loja, total = soma, sem nome de cliente, profissional ou serviço, loja que falha é dita,
-- e período limitado. O teste grátis da
-- unidade nova é provado em teste-gratis-por-responsavel.sql ("segunda unidade").
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.confere(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo;
  END IF;
END $f$;
-- o erro do pedido feito por essa pessoa ('' = não recusou)
CREATE FUNCTION pg_temp.recusa(_quem text, _q text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', (SELECT i.id FROM ids i WHERE i.nome = _quem))::text, true);
  BEGIN
    EXECUTE _q;
  EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE;
  END;
  RETURN '';
END $f$;
CREATE FUNCTION pg_temp.resumo(_quem text) RETURNS jsonb LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', (SELECT i.id FROM ids i WHERE i.nome = _quem))::text, true);
  RETURN public.brizu_resumo_das_unidades('2025-03-01', '2025-03-31');
END $f$;
CREATE FUNCTION pg_temp.nomes(_r jsonb) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(l->>'nome', ',' ORDER BY l->>'nome'), 'nenhuma') FROM jsonb_array_elements(_r->'lojas') l
$f$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;

DO $monta$
DECLARE
  n text; v_a uuid; v_b uuid; v_c uuid; v_loja uuid; v_prof uuid; v_serv uuid; v_cli uuid; v_dono text;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona','outra','socia_a','admin_a','gerente_a','recepcao_a','profissional_a','cliente_a','exsocia','estranho','plataforma'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
  END LOOP;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT i.id, 'prova-unidades-' || i.id || '@teste.invalid', now() FROM ids i;
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('plataforma'), 'super_admin');

  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Unidade A', 'prova-unidade-a', 'active', now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_a;
  -- B: a dona principal é outra, a nossa é sócia; plano vencido; fuso de Manaus
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('outra'), 'Unidade B', 'prova-unidade-b', 'canceled', now() - interval '90 days', 'America/Manaus')
  RETURNING id INTO v_b;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('outra'), 'Loja C de outra', 'prova-unidade-c', 'active', now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_c;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_a, pg_temp.id('dona'), 'owner'), (v_a, pg_temp.id('socia_a'), 'owner'), (v_a, pg_temp.id('admin_a'), 'admin'),
    (v_a, pg_temp.id('gerente_a'), 'manager'), (v_a, pg_temp.id('recepcao_a'), 'reception'),
    (v_a, pg_temp.id('profissional_a'), 'professional'),
    (v_b, pg_temp.id('outra'), 'owner'), (v_b, pg_temp.id('dona'), 'owner'),
    (v_c, pg_temp.id('outra'), 'owner'), (v_c, pg_temp.id('dona'), 'manager')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_a, pg_temp.id('exsocia'), 'owner');
  DELETE FROM public.shop_members WHERE shop_id = v_a AND user_id = pg_temp.id('exsocia');

  -- um atendimento concluído, um cancelado e uma receita por loja, com valores diferentes
  FOR v_loja, v_dono IN VALUES (v_a, '1'), (v_b, '2'), (v_c, '4') LOOP
    INSERT INTO public.services (shop_id, name) VALUES (v_loja, 'Serviço secreto ' || v_dono) RETURNING id INTO v_serv;
    INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Prof secreta ' || v_dono) RETURNING id INTO v_prof;
    INSERT INTO public.clients (shop_id, name, phone, created_at)
    VALUES (v_loja, 'Cliente secreta ' || v_dono, '+551190000000' || v_dono, '2025-03-05 12:00:00+00') RETURNING id INTO v_cli;
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price) VALUES
      (v_loja, v_prof, v_serv, v_cli, '2025-03-10 15:00:00+00', '2025-03-10 15:30:00+00', 'completed', 100 * v_dono::int),
      (v_loja, v_prof, v_serv, v_cli, '2025-03-11 15:00:00+00', '2025-03-11 15:30:00+00', 'canceled', 77);
    INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date) VALUES
      (v_loja, 'income', 1000 * v_dono::int, '2025-03-10'), (v_loja, 'expense', 10 * v_dono::int, '2025-03-12');
  END LOOP;
  INSERT INTO ids VALUES ('a', v_a), ('b', v_b), ('c', v_c);
  UPDATE public.clients SET auth_user_id = pg_temp.id('cliente_a') WHERE shop_id = v_a;
  SET LOCAL session_replication_role = origin;
END $monta$;

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

DO $contas$
DECLARE r jsonb := pg_temp.resumo('dona'); l jsonb; propria jsonb;
BEGIN
  PERFORM pg_temp.confere('lojas da dona', pg_temp.nomes(r), 'Unidade A,Unidade B');
  PERFORM pg_temp.confere('nada faltou', r->>'faltaram', '0');
  -- cada loja igual ao relatório dela
  FOR l IN SELECT * FROM jsonb_array_elements(r->'lojas') LOOP
    propria := public.brizu_relatorio_da_loja((l->>'id')::uuid, '2025-03-01', '2025-03-31');
    PERFORM pg_temp.confere(l->>'nome' || ': atendimentos', (l->'atendimentos')::text, (propria->'atendimentos')::text);
    PERFORM pg_temp.confere(l->>'nome' || ': livro', (l->'livro')::text, (propria->'livro')::text);
    PERFORM pg_temp.confere(l->>'nome' || ': clientes', (l->'clientes')::text,
      jsonb_build_object('total', propria->'clientes'->'total', 'novos', propria->'clientes'->'novos')::text);
    PERFORM pg_temp.confere(l->>'nome' || ': vencida', l->>'vencida', (l->>'nome' = 'Unidade B')::text);
  END LOOP;
  PERFORM pg_temp.confere('total de atendimentos', (r->'total'->'atendimentos')::text,
    '{"total": 4, "faltas": 0, "cancelados": 2, "concluidos": 2, "concluidos_centavos": 30000}'::jsonb::text);
  PERFORM pg_temp.confere('total do livro', (r->'total'->'livro')::text,
    '{"receitas_centavos": 3000, "despesas_centavos": 30, "devolucoes_centavos": 0}'::jsonb::text);
  PERFORM pg_temp.confere('sem total de clientes', coalesce(r->'total'->>'clientes', 'sem'), 'sem');
  PERFORM pg_temp.confere('nenhum nome de pessoa ou serviço', (r::text ~ 'secret')::text, 'false');
END $contas$;

DO $papeis$
DECLARE quem text;
BEGIN
  -- cada uma vê só o que é dela como dona
  PERFORM pg_temp.confere('sócia de A', pg_temp.nomes(pg_temp.resumo('socia_a')), 'Unidade A');
  PERFORM pg_temp.confere('a outra', pg_temp.nomes(pg_temp.resumo('outra')), 'Loja C de outra,Unidade B');
  FOREACH quem IN ARRAY ARRAY['admin_a','gerente_a','recepcao_a','profissional_a','cliente_a','exsocia','estranho','plataforma'] LOOP
    PERFORM pg_temp.confere(quem || ': nenhuma loja', pg_temp.nomes(pg_temp.resumo(quem)), 'nenhuma');
  END LOOP;
  PERFORM pg_temp.confere('sem pessoa', pg_temp.recusa('ninguem',
    'SELECT public.brizu_resumo_das_unidades(current_date, current_date)'), '42501');
  -- período
  PERFORM pg_temp.confere('nulo', pg_temp.recusa('dona', 'SELECT public.brizu_resumo_das_unidades(NULL, current_date)'), '22023');
  PERFORM pg_temp.confere('invertido', pg_temp.recusa('dona',
    'SELECT public.brizu_resumo_das_unidades(current_date, current_date - 1)'), '22023');
  PERFORM pg_temp.confere('367 dias', pg_temp.recusa('dona',
    'SELECT public.brizu_resumo_das_unidades(date ''2024-01-01'', date ''2025-01-01'')'), '22023');
  PERFORM pg_temp.confere('366 dias', pg_temp.recusa('dona',
    'SELECT public.brizu_resumo_das_unidades(date ''2024-01-01'', date ''2024-12-31'')'), '');
END $papeis$;

SET LOCAL ROLE anon;
SELECT pg_temp.confere('anon', pg_temp.recusa('dona', 'SELECT public.brizu_resumo_das_unidades(current_date, current_date)'), '42501');
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- uma loja que falha ao somar é dita, e o total é só das outras
CREATE OR REPLACE FUNCTION public.brizu_relatorio_da_loja(_shop_id uuid, _de date, _ate date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog' AS $$
BEGIN
  IF _shop_id = (SELECT id FROM public.shops WHERE slug = 'prova-unidade-b') THEN
    RAISE EXCEPTION 'falha de prova';
  END IF;
  RETURN '{"atendimentos":{"total":1,"concluidos":1,"cancelados":0,"faltas":0,"concluidos_centavos":5},
           "livro":{"receitas_centavos":7,"despesas_centavos":0,"devolucoes_centavos":0},
           "clientes":{"total":1,"novos":0}}'::jsonb;
END $$;
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
DO $falha$
DECLARE r jsonb := pg_temp.resumo('dona');
BEGIN
  PERFORM pg_temp.confere('faltou uma', r->>'faltaram', '1');
  PERFORM pg_temp.confere('a que faltou', (SELECT l->>'nome' FROM jsonb_array_elements(r->'lojas') l WHERE (l->>'erro')::boolean), 'Unidade B');
  PERFORM pg_temp.confere('sem números dela', (SELECT coalesce(l->>'livro', 'sem') FROM jsonb_array_elements(r->'lojas') l WHERE (l->>'erro')::boolean), 'sem');
  PERFORM pg_temp.confere('total só das outras', r->'total'->'livro'->>'receitas_centavos', '7');
END $falha$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

ROLLBACK;
