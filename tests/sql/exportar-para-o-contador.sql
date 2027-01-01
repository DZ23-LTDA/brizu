-- O arquivo do contador fecha com os Relatórios, e a saída fica registrada (20261124003598).
--
-- Como a API vê: session_user = authenticator. Prova:
--   * dona e sócia exportam; admin, gerente, recepção, profissional, cliente, ex-sócia, estranha, dona de OUTRO
--     estabelecimento e quem não tem sessão recebem forbidden, sem registro e sem aviso;
--   * login de mais de 15 minutos é recusado, também para a dona;
--   * os totais e a soma das linhas são os de brizu_relatorio_da_loja no mesmo período;
--   * devolução e contestação aparecem uma vez, com o código da venda; a comissão fica fora dos totais do livro;
--   * o dia é o do estabelecimento: comissão nascida às 23h30 do último dia entra, à 0h30 do dia seguinte não;
--   * nenhum nome de cliente sai; 1.500 lançamentos saem inteiros;
--   * cada saída grava um registro e um aviso; se o registro falha, nada volta; o sexto pedido na mesma hora é recusado;
--   * funciona com o plano vencido.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid, _sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE
  v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN _uid IS NULL THEN json_build_object('role', 'authenticated')
         ELSE json_build_object('sub', _uid, 'role', 'authenticated',
           'amr', json_build_array(json_build_object('method', 'password', 'timestamp',
                    extract(epoch FROM clock_timestamp())::bigint - coalesce(nullif(current_setting('prova.idade_do_login', true), ''), '0')::int))) END::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := jsonb_build_object('erro', SQLERRM);
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

CREATE FUNCTION pg_temp.exporta(_uid uuid, _loja uuid, _de date, _ate date) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_uid, format('SELECT public.brizu_exportar_para_o_contador(%L, %L, %L)', _loja, _de, _ate));
$f$;

CREATE FUNCTION pg_temp.registros(_uid uuid, _loja uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_uid, format(
    'SELECT coalesce(jsonb_agg(to_jsonb(x)), ''[]'') FROM public.brizu_exportacoes_para_o_contador(%L) x', _loja));
$f$;

CREATE FUNCTION pg_temp.soma(_res jsonb, _lista text, _tipos text[] DEFAULT NULL) RETURNS bigint LANGUAGE sql AS $f$
  SELECT coalesce(sum((x ->> 'centavos')::bigint), 0)::bigint FROM jsonb_array_elements(_res -> _lista) x
   WHERE _tipos IS NULL OR x ->> 'tipo' = ANY (_tipos);
$f$;

CREATE FUNCTION pg_temp.registro_quebrado() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  RAISE EXCEPTION 'registro indisponível';
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid();
  v_admin constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_prof constant uuid := gen_random_uuid();
  v_cliente constant uuid := gen_random_uuid();
  v_ex constant uuid := gen_random_uuid();
  v_estranha constant uuid := gen_random_uuid();
  v_dona2 constant uuid := gen_random_uuid();
  v_atend constant uuid := gen_random_uuid();
  v_comanda constant uuid := gen_random_uuid();
  v_venda constant uuid := gen_random_uuid();
  v_pg_lanc constant uuid := gen_random_uuid();
  v_pg_lanc2 constant uuid := gen_random_uuid();
  v_loja uuid; v_loja2 uuid; v_cat uuid; v_ficha uuid;
  v_quem uuid; v_res jsonb; v_livro jsonb; v_linha jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'prova-3495-' || u || '@teste.invalid', now()
    FROM unnest(ARRAY[v_dona, v_socia, v_admin, v_gerente, v_recepcao, v_prof, v_cliente, v_ex, v_estranha, v_dona2]) u;
  INSERT INTO public.profiles (id, full_name) VALUES (v_socia, 'Sócia 3495') ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  -- plano vencido: exportar não depende de pagar
  INSERT INTO public.shops (owner_id, name, slug, ramos, plan_status, trial_ends_at, timezone)
  VALUES (v_dona, 'Prova 3495 A', 'prova-3495-a-' || replace(v_dona::text, '-', ''), ARRAY['salao'],
          'active', now() - interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, ramos, plan_status, trial_ends_at, timezone)
  VALUES (v_dona2, 'Prova 3495 B', 'prova-3495-b-' || replace(v_dona2::text, '-', ''), ARRAY['salao'],
          'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_socia, 'owner'), (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'),
    (v_loja, v_recepcao, 'reception'), (v_loja, v_prof, 'professional'), (v_loja, v_ex, 'owner');
  DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = v_ex;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Fulana Secreta', '11933333333', v_cliente);
  INSERT INTO public.professionals (shop_id, user_id, name) VALUES (v_loja, v_prof, 'Bia 3495') RETURNING id INTO v_ficha;
  INSERT INTO public.finance_categories (shop_id, name, kind) VALUES (v_loja, 'Aluguel 3495', 'expense') RETURNING id INTO v_cat;

  INSERT INTO public.finance_entries (id, shop_id, category_id, kind, amount_cents, description, entry_date, payment_method,
                                      appointment_id, comanda_id, external_ref, devolve_receita_id) VALUES
    (v_venda, v_loja, NULL, 'income', 10000, 'Corte da Fulana Secreta', '2026-11-01', 'pix', v_atend, v_comanda, NULL, NULL),
    (gen_random_uuid(), v_loja, NULL, 'expense', 3000, 'Devolução à Fulana Secreta', '2026-11-05', 'online', NULL, NULL, 'estorno:' || gen_random_uuid(), v_venda),
    (gen_random_uuid(), v_loja, NULL, 'expense', 2000, 'Contestação perdida', '2026-11-06', 'online', NULL, NULL, 'contestacao:' || gen_random_uuid(), v_venda),
    (gen_random_uuid(), v_loja, v_cat, 'expense', 50000, 'Aluguel de novembro', '2026-11-30', NULL, NULL, NULL, NULL, NULL),
    -- despesas que são pagamento de comissão (003555): o contador as separa (seção comissoes_pagas), senão somam duas vezes
    (v_pg_lanc, v_loja, NULL, 'expense', 4050, 'Comissão paga à Bia', '2026-11-20', NULL, NULL, NULL, NULL, NULL),
    (v_pg_lanc2, v_loja, NULL, 'expense', 8500, 'Comissão paga à Bia (despesa, com devolução)', '2026-11-21', NULL, NULL, NULL, NULL, NULL),
    -- fora do período e de outro estabelecimento
    (gen_random_uuid(), v_loja, NULL, 'income', 777, 'antes', '2026-10-31', 'cash', NULL, NULL, NULL, NULL),
    (gen_random_uuid(), v_loja, NULL, 'income', 888, 'depois', '2026-12-01', 'cash', NULL, NULL, NULL, NULL),
    (gen_random_uuid(), v_loja2, NULL, 'income', 999, 'outro', '2026-11-10', 'cash', NULL, NULL, NULL, NULL);
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date, payment_method)
  SELECT v_loja, 'income', 100, '2026-11-15', 'cash' FROM generate_series(1, 1500);
  INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status, paid_at, created_at) VALUES
    (v_loja, v_ficha, v_atend, 40.50, 'paid', '2026-12-06 01:00:00+00', '2026-11-01 15:00:00+00'),
    -- 23h30 de 30/11 em São Paulo: entra
    (v_loja, v_ficha, gen_random_uuid(), 10.00, 'pending', NULL, '2026-12-01 02:30:00+00'),
    -- 0h30 de 01/12: não entra; 23h30 de 31/10: não entra; cancelada: não entra
    (v_loja, v_ficha, gen_random_uuid(), 5.55, 'pending', NULL, '2026-12-01 03:30:00+00'),
    (v_loja, v_ficha, gen_random_uuid(), 6.66, 'pending', NULL, '2026-11-01 02:30:00+00'),
    (v_loja, v_ficha, gen_random_uuid(), 7.77, 'canceled', NULL, '2026-11-10 15:00:00+00');
  -- os pagamentos que apontam para as despesas acima: o arquivo os tira das despesas e os lista em comissoes_pagas.
  -- o 2o tem desconto de adiantamento (4000) além do devolvido (1500): a DESPESA lançada é total-devolvida = 8500 (o
  -- adiantamento é tesouraria, não reduz a despesa), e o líquido do arquivo vem de f.amount_cents (8500) = bruto-
  -- devolvido. ambos com comissoes = '{}' (órfãos do período): provam que o pagamento NÃO some do arquivo.
  INSERT INTO private.brizu_pagamentos_de_comissao (id, shop_id, profissional_id, comissoes, total_cents, desconto_cents, devolvida_cents, forma, pago_por, lancamento_id)
    VALUES (gen_random_uuid(), v_loja, v_ficha, ARRAY[]::uuid[], 4050, 0, 0, 'pix', v_dona, v_pg_lanc),
           (gen_random_uuid(), v_loja, v_ficha, ARRAY[]::uuid[], 10000, 4000, 1500, 'pix', v_dona, v_pg_lanc2);
  SET LOCAL session_replication_role = origin;

  -- quem não pode, e nada fica registrado
  FOREACH v_quem IN ARRAY ARRAY[v_admin, v_gerente, v_recepcao, v_prof, v_cliente, v_ex, v_estranha, v_dona2, NULL::uuid] LOOP
    v_res := pg_temp.exporta(v_quem, v_loja, '2026-11-01', '2026-11-30');
    IF v_res ->> 'erro' IS DISTINCT FROM 'forbidden' THEN RAISE EXCEPTION 'recusa esperada, veio %', left(v_res::text, 200); END IF;
    v_res := pg_temp.registros(v_quem, v_loja);
    IF v_res ->> 'erro' IS DISTINCT FROM 'forbidden' THEN RAISE EXCEPTION 'leu os registros sem poder: %', v_res; END IF;
  END LOOP;

  -- login de 16 minutos atrás: nem a dona
  PERFORM set_config('prova.idade_do_login', '960', true);
  v_res := pg_temp.exporta(v_dona, v_loja, '2026-11-01', '2026-11-30');
  IF v_res ->> 'erro' IS DISTINCT FROM 'LOGIN_RECENTE_NECESSARIO' THEN RAISE EXCEPTION 'login antigo passou: %', left(v_res::text, 200); END IF;
  PERFORM set_config('prova.idade_do_login', '0', true);

  -- período torto
  IF pg_temp.exporta(v_dona, v_loja, '2026-11-30', '2026-11-01') ->> 'erro' IS DISTINCT FROM 'PERIODO_INVALIDO'
     OR pg_temp.exporta(v_dona, v_loja, NULL, '2026-11-01') ->> 'erro' IS DISTINCT FROM 'PERIODO_INVALIDO'
     OR pg_temp.exporta(v_dona, v_loja, '-infinity', 'infinity') ->> 'erro' IS DISTINCT FROM 'PERIODO_INVALIDO'
     OR pg_temp.exporta(v_dona, v_loja, '2025-11-01', '2026-11-02') ->> 'erro' IS DISTINCT FROM 'PERIODO_LONGO' THEN
    RAISE EXCEPTION 'período torto passou';
  END IF;
  IF EXISTS (SELECT 1 FROM public.audit_logs WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM private.brizu_avisos_por_email WHERE user_id = v_dona) THEN
    RAISE EXCEPTION 'pedido recusado deixou registro ou aviso';
  END IF;

  -- a sócia exporta novembro
  v_res := pg_temp.exporta(v_socia, v_loja, '2026-11-01', '2026-11-30');
  IF v_res ? 'erro' THEN RAISE EXCEPTION 'a sócia devia exportar: %', v_res; END IF;
  v_livro := pg_temp.como(v_dona, format('SELECT public.brizu_relatorio_da_loja(%L, %L, %L) -> ''livro''', v_loja, '2026-11-01', '2026-11-30'));
  -- a comissão paga virou despesa no relatório interno (003555: despesas 67550); o arquivo do
  -- contador a separa (competência em comissões 5050, despesa realizada em comissões pagas 12550), sem somar em dobro
  IF v_livro IS DISTINCT FROM '{"receitas_centavos": 160000, "despesas_centavos": 67550, "devolucoes_centavos": 5000}'::jsonb
     OR (v_res -> 'totais') - ARRAY['comissoes_centavos', 'comissoes_pagas_centavos', 'descontos_dados_centavos'] IS DISTINCT FROM '{"receitas_centavos": 160000, "despesas_centavos": 55000, "devolucoes_centavos": 5000}'::jsonb THEN
    RAISE EXCEPTION 'o contador devia separar as comissões pagas das despesas: relatorio=% x exportar=%', v_livro, v_res -> 'totais';
  END IF;
  IF pg_temp.soma(v_res, 'lancamentos', ARRAY['receita']) <> 160000
     OR pg_temp.soma(v_res, 'lancamentos', ARRAY['despesa']) <> 50000
     OR pg_temp.soma(v_res, 'lancamentos', ARRAY['devolucao']) <> 3000
     OR pg_temp.soma(v_res, 'lancamentos', ARRAY['contestacao']) <> 2000
     OR jsonb_array_length(v_res -> 'lancamentos') <> 1504 THEN
    RAISE EXCEPTION 'a soma das linhas não fecha com os totais';
  END IF;

  -- as linhas: o código da venda na devolução, a descrição só na despesa comum, nada de cliente
  SELECT x INTO v_linha FROM jsonb_array_elements(v_res -> 'lancamentos') x WHERE x ->> 'tipo' = 'devolucao';
  -- cheio/desconto entram em toda linha (003628): na devolução o desconto é 0 e o cheio é o próprio valor
  IF v_linha IS DISTINCT FROM jsonb_build_object('dia', '2026-11-05', 'tipo', 'devolucao', 'categoria', NULL, 'descricao', NULL,
       'forma', 'online', 'centavos', 3000, 'atendimento', left(v_atend::text, 8), 'comanda', left(v_comanda::text, 8),
       'cheio', 3000, 'desconto', 0) THEN
    RAISE EXCEPTION 'devolução errada: %', v_linha;
  END IF;
  SELECT x INTO v_linha FROM jsonb_array_elements(v_res -> 'lancamentos') x WHERE x ->> 'tipo' = 'despesa';
  IF v_linha ->> 'descricao' IS DISTINCT FROM 'Aluguel de novembro' OR v_linha ->> 'categoria' IS DISTINCT FROM 'Aluguel 3495' THEN
    RAISE EXCEPTION 'despesa errada: %', v_linha;
  END IF;
  IF v_res::text ~ 'Fulana|Secreta|11933333333' THEN RAISE EXCEPTION 'saiu dado de cliente'; END IF;

  -- as comissões: duas, com o dia do estabelecimento
  IF v_res -> 'comissoes' -> 0 IS DISTINCT FROM jsonb_build_object('dia', '2026-11-01', 'profissional', 'Bia 3495', 'centavos', 4050,
       'paga', true, 'paga_em', '2026-12-05', 'atendimento', left(v_atend::text, 8))
     OR v_res -> 'comissoes' -> 1 ->> 'dia' IS DISTINCT FROM '2026-11-30'
     OR jsonb_array_length(v_res -> 'comissoes') <> 2
     OR (v_res -> 'totais' ->> 'comissoes_centavos')::bigint IS DISTINCT FROM 5050 THEN
    RAISE EXCEPTION 'comissões erradas: %', v_res -> 'comissoes';
  END IF;

  -- comissões pagas: as duas despesas de pagamento viraram seção própria, pela data do pagamento,
  -- com bruto/devolvido/líquido; o líquido (a despesa reconhecida = bruto − devolvido) soma 12550. Nenhuma some do arquivo,
  -- nenhuma entra nas despesas comuns (a soma de 'despesa' acima segue 50000).
  IF jsonb_array_length(v_res -> 'comissoes_pagas') <> 2
     OR (v_res -> 'totais' ->> 'comissoes_pagas_centavos')::bigint IS DISTINCT FROM 12550
     OR v_res -> 'comissoes_pagas' -> 0 IS DISTINCT FROM jsonb_build_object('dia', '2026-11-20',
          'profissional', 'Bia 3495', 'bruto', 4050, 'devolvido', 0, 'liquido', 4050)
     OR v_res -> 'comissoes_pagas' -> 1 IS DISTINCT FROM jsonb_build_object('dia', '2026-11-21',
          'profissional', 'Bia 3495', 'bruto', 10000, 'devolvido', 1500, 'liquido', 8500) THEN
    RAISE EXCEPTION 'comissões pagas erradas: %', v_res -> 'comissoes_pagas';
  END IF;

  -- o registro e o aviso à dona
  v_res := pg_temp.registros(v_dona, v_loja);
  IF jsonb_array_length(v_res) IS DISTINCT FROM 1 OR v_res -> 0 ->> 'quem' IS DISTINCT FROM 'Sócia 3495'
     OR v_res -> 0 ->> 'de' <> '2026-11-01' OR v_res -> 0 ->> 'ate' <> '2026-11-30' OR (v_res -> 0 ->> 'quantidade')::int <> 1508 THEN
    RAISE EXCEPTION 'registro errado: %', v_res;
  END IF;
  SELECT a.dados INTO v_linha FROM private.brizu_avisos_por_email a WHERE a.user_id = v_dona AND a.tipo = 'financeiro.exportado';
  IF v_linha ->> 'quem' IS DISTINCT FROM 'Sócia 3495' OR v_linha -> 'pela_dona' IS DISTINCT FROM 'false'::jsonb
     OR v_linha ->> 'de' IS DISTINCT FROM '2026-11-01' OR v_linha::text ~ 'Fulana' THEN
    RAISE EXCEPTION 'aviso à dona errado: %', v_linha;
  END IF;

  -- o registro falhou: nada sai
  CREATE TRIGGER quebra_3495 BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION pg_temp.registro_quebrado();
  v_res := pg_temp.exporta(v_dona, v_loja, '2026-11-01', '2026-11-30');
  IF v_res ->> 'erro' IS DISTINCT FROM 'registro indisponível' THEN RAISE EXCEPTION 'saiu sem registro: %', left(v_res::text, 200); END IF;
  DROP TRIGGER quebra_3495 ON public.audit_logs;

  -- período vazio: listas vazias, sem registro
  v_res := pg_temp.exporta(v_dona2, v_loja2, '2026-01-01', '2026-01-31');
  IF v_res -> 'lancamentos' IS DISTINCT FROM '[]'::jsonb OR v_res -> 'comissoes' IS DISTINCT FROM '[]'::jsonb
     OR EXISTS (SELECT 1 FROM public.audit_logs WHERE shop_id = v_loja2) THEN
    RAISE EXCEPTION 'período vazio errado: %', v_res;
  END IF;

  -- o teto por hora é de cada pessoa
  FOR i IN 1..5 LOOP
    v_res := pg_temp.exporta(v_dona, v_loja, '2026-10-31', '2026-10-31');
    IF v_res ? 'erro' THEN RAISE EXCEPTION 'o pedido % devia passar: %', i, v_res; END IF;
  END LOOP;
  v_res := pg_temp.exporta(v_dona, v_loja, '2026-10-31', '2026-10-31');
  IF v_res ->> 'erro' IS DISTINCT FROM 'LIMITE_DE_EXPORTACOES' THEN RAISE EXCEPTION 'o sexto pedido passou: %', left(v_res::text, 200); END IF;
  IF pg_temp.exporta(v_socia, v_loja, '2026-10-31', '2026-10-31') ? 'erro' THEN RAISE EXCEPTION 'o teto da dona segurou a sócia'; END IF;

  RAISE NOTICE 'exportar-para-o-contador OK';
END $$;

-- === 003628: a receita mostra o desconto (cheio/desconto/recebido), sem mudar o recebido nem os totais ===
DO $$
DECLARE
  v_dona3 constant uuid := gen_random_uuid();
  v_ap_c constant uuid := gen_random_uuid();
  v_ap_s constant uuid := gen_random_uuid();
  v_cm3 constant uuid := gen_random_uuid();
  v_cm4 constant uuid := gen_random_uuid();
  v_cm5 constant uuid := gen_random_uuid();
  v_ap_p constant uuid := gen_random_uuid();
  v_loja3 uuid; v_prof3 uuid; v_serv3 uuid;
  v_res jsonb; v_l jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona3, 'prova-3628-' || v_dona3 || '@teste.invalid', now());
  INSERT INTO public.shops (owner_id, name, slug, ramos, plan_status, trial_ends_at, timezone)
  VALUES (v_dona3, 'Prova 3628', 'prova-3628-' || replace(v_dona3::text, '-', ''), ARRAY['salao'], 'active', now() + interval '7 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja3;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja3, v_dona3, 'owner');
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja3, 'Prof 3628') RETURNING id INTO v_prof3;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja3, 'Corte', 100, 30) RETURNING id INTO v_serv3;
  -- agendamentos com desconto: ap_c entra numa comanda (promo embutida no preço); ap_s é concluído direto
  INSERT INTO public.appointments (id, shop_id, professional_id, service_id, starts_at, ends_at, status, price, preco_cheio_cents, desconto_cents) VALUES
    (v_ap_c, v_loja3, v_prof3, v_serv3, '2026-11-10 12:00-03', '2026-11-10 12:30-03', 'completed', 90, 10000, 1000),
    (v_ap_s, v_loja3, v_prof3, v_serv3, '2026-11-11 12:00-03', '2026-11-11 12:30-03', 'completed', 85, 10000, 1500),
    (v_ap_p, v_loja3, v_prof3, v_serv3, '2026-11-13 12:00-03', '2026-11-13 12:30-03', 'completed', 90, 10000, 1000);
  -- comandas: cm3 desconto manual sem agendamento; cm4 do agendamento ap_c (promo 1000) + desconto 2000;
  -- cm5 vinculada ao agendamento ap_p mas SÓ com produto (venda à parte): NÃO herda o desconto do atendimento
  INSERT INTO public.comandas (id, shop_id, appointment_id, status, total_cents, discount_cents) VALUES
    (v_cm3, v_loja3, NULL,   'closed', 8000, 2000),
    (v_cm4, v_loja3, v_ap_c, 'closed', 7000, 2000),
    (v_cm5, v_loja3, v_ap_p, 'closed', 9000,    0);
  -- itens: cm4 tem o serviço do atendimento (a guarda soma a promo); cm5 só produto (a guarda não soma)
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents) VALUES
    (v_cm4, v_loja3, 'service', v_serv3, 'Corte',  9000, 1, 9000),
    (v_cm5, v_loja3, 'product', NULL,    'Pomada', 9000, 1, 9000);
  -- uma receita por venda, pelo valor RECEBIDO (líquido)
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date, payment_method, appointment_id, comanda_id) VALUES
    (v_loja3, 'income', 8000, '2026-11-10', 'pix',  NULL,   v_cm3),
    (v_loja3, 'income', 7000, '2026-11-10', 'pix',  NULL,   v_cm4),
    (v_loja3, 'income', 8500, '2026-11-11', 'pix',  v_ap_s, NULL),
    (v_loja3, 'income', 5000, '2026-11-12', 'cash', NULL,   NULL),
    (v_loja3, 'income', 9000, '2026-11-13', 'pix',  NULL,   v_cm5);
  SET LOCAL session_replication_role = origin;

  v_res := pg_temp.exporta(v_dona3, v_loja3, '2026-11-01', '2026-11-30');
  IF v_res ? 'erro' THEN RAISE EXCEPTION '3628: a dona devia exportar: %', v_res; END IF;

  -- comanda com desconto manual (sem agendamento): desconto 2000, cheio 10000, recebido 8000
  SELECT x INTO v_l FROM jsonb_array_elements(v_res -> 'lancamentos') x WHERE (x ->> 'centavos')::int = 8000 AND x ->> 'tipo' = 'receita';
  IF (v_l ->> 'desconto')::int <> 2000 OR (v_l ->> 'cheio')::int <> 10000 THEN RAISE EXCEPTION '3628: comanda manual errada: %', v_l; END IF;
  -- comanda do agendamento: desconto da comanda (2000) + promo do agendamento (1000) = 3000, cheio 10000, recebido 7000
  SELECT x INTO v_l FROM jsonb_array_elements(v_res -> 'lancamentos') x WHERE (x ->> 'centavos')::int = 7000 AND x ->> 'tipo' = 'receita';
  IF (v_l ->> 'desconto')::int <> 3000 OR (v_l ->> 'cheio')::int <> 10000 THEN RAISE EXCEPTION '3628: comanda do agendamento errada: %', v_l; END IF;
  -- atendimento concluído sem comanda: desconto 1500, cheio 10000, recebido 8500
  SELECT x INTO v_l FROM jsonb_array_elements(v_res -> 'lancamentos') x WHERE (x ->> 'centavos')::int = 8500 AND x ->> 'tipo' = 'receita';
  IF (v_l ->> 'desconto')::int <> 1500 OR (v_l ->> 'cheio')::int <> 10000 THEN RAISE EXCEPTION '3628: atendimento sem comanda errado: %', v_l; END IF;
  -- receita manual (sem venda): sem desconto, cheio = o próprio valor
  SELECT x INTO v_l FROM jsonb_array_elements(v_res -> 'lancamentos') x WHERE (x ->> 'centavos')::int = 5000 AND x ->> 'tipo' = 'receita';
  IF (v_l ->> 'desconto')::int <> 0 OR (v_l ->> 'cheio')::int <> 5000 THEN RAISE EXCEPTION '3628: receita manual errada: %', v_l; END IF;
  -- comanda vinculada ao atendimento mas SÓ com produto: NÃO herda o desconto do atendimento (guarda do serviço).
  -- desconto = 0 (comanda sem desconto manual e o serviço do ap_p não está nesta comanda), cheio = recebido = 9000.
  SELECT x INTO v_l FROM jsonb_array_elements(v_res -> 'lancamentos') x WHERE (x ->> 'centavos')::int = 9000 AND x ->> 'tipo' = 'receita';
  IF (v_l ->> 'desconto')::int <> 0 OR (v_l ->> 'cheio')::int <> 9000 THEN RAISE EXCEPTION '3628: comanda só-produto herdou o desconto do atendimento (deveria ser 0): %', v_l; END IF;

  -- o recebido (único valor somado) não muda; descontos_dados é informativo: 2000+3000+1500+0+0 = 6500
  IF pg_temp.soma(v_res, 'lancamentos', ARRAY['receita']) <> 37500
     OR (v_res -> 'totais' ->> 'receitas_centavos')::bigint <> 37500
     OR (v_res -> 'totais' ->> 'descontos_dados_centavos')::bigint <> 6500 THEN
    RAISE EXCEPTION '3628: totais do desconto errados: %', v_res -> 'totais';
  END IF;

  RAISE NOTICE 'contador-mostra-o-desconto OK';
END $$;

ROLLBACK;
