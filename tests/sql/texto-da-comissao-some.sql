-- Prova da 20261124003589: o texto livre das comissões e do histórico some com a ficha e com o profissional que sai.
--   1  some cada texto da ficha, e só o texto: todo o resto das linhas fica igual, e a conta do dinheiro também;
--   2  a ficha de outra pessoa não muda; o motivo que o sistema escreve no histórico fica;
--   3  o que estava aberto continua aberto, a tela o recebe com 'Apagado', e a dona responde e corrige;
--   4  o escrito depois, sobre a ficha anonimizada, não fica; sobre a outra ficha, fica;
--   5  o profissional que exclui a conta: somem o que ele escreveu e o que responderam, e a dona ainda responde o aberto;
--   6  sessão de suporte: nenhuma rotina que devolve ou recebe estes textos abre, nem a leitura direta do histórico;
--   7  "Baixar meus dados" do profissional sai sem os textos, e as rotinas novas não são chamadas de fora.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('conta'), ('equipe'), ('equipe_s'), ('dona_s'), ('loja'), ('ana'), ('corte'), ('modelo'), ('pedido'), ('suporte_s');
-- x é a ficha que vai ser anonimizada; y, a de outra pessoa. Cada uma com os mesmos atendimentos e comissões
INSERT INTO ids (nome) SELECT p || '_' || n FROM unnest(ARRAY['x', 'y']) p,
  unnest(ARRAY['ficha', 'a_aberta', 'a_respondida', 'a_paga', 'a_pedido', 'a_mantido', 'a_livre', 'a_nova', 'comanda', 'item',
               'c_aberta', 'c_respondida', 'c_paga', 'c_diferenca', 'c_item', 'c_nova', 'pacote', 'c_pacote', 'clube', 'c_clube', 'c_clube_dif']) n;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(_quem))::text, true);
  EXECUTE _sql INTO v;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN v;
END $f$;

DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at)
  SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '3589-' || nome || '@teste.invalid', now(), now() - interval '30 days'
    FROM ids WHERE nome IN ('dona', 'conta', 'equipe');
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, plan_status, bookings_enabled, city, ramos)
  VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'Teste 3589', 'teste-3589-' || pg_temp.id('loja'), 'America/Sao_Paulo',
          now() + interval '20 days', 'active', true, 'Prova', ARRAY['barbearia']);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'owner'), (pg_temp.id('loja'), pg_temp.id('conta'), 'professional');
  INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct)
  VALUES (pg_temp.id('ana'), pg_temp.id('loja'), 'Ana', pg_temp.id('conta'), true, 40);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES (pg_temp.id('corte'), pg_temp.id('loja'), 'Corte', 50, 30);
  INSERT INTO public.clients (id, shop_id, name, phone)
  VALUES (pg_temp.id('x_ficha'), pg_temp.id('loja'), 'Cliente X', '11955553589'), (pg_temp.id('y_ficha'), pg_temp.id('loja'), 'Cliente Y', '11955553590');
  INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
  SELECT pg_temp.id(f || '_' || a), pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id(f || '_ficha'), pg_temp.id('corte'),
         now() - n * interval '1 day', now() - n * interval '1 day' + interval '30 minutes', 'completed', 50
    FROM (VALUES ('x', 0), ('y', 10)) p(f, base),
         LATERAL unnest(ARRAY['a_aberta', 'a_respondida', 'a_paga', 'a_pedido', 'a_mantido', 'a_livre', 'a_nova']) WITH ORDINALITY t(a, i), LATERAL (SELECT base + i AS n) d;
  INSERT INTO public.comandas (id, shop_id, client_id, professional_id, status)
  SELECT pg_temp.id(f || '_comanda'), pg_temp.id('loja'), pg_temp.id(f || '_ficha'), pg_temp.id('ana'), 'closed' FROM unnest(ARRAY['x', 'y']) f;
  INSERT INTO public.comanda_items (id, shop_id, comanda_id, kind, name, unit_price_cents, quantity, total_cents)
  SELECT pg_temp.id(f || '_item'), pg_temp.id('loja'), pg_temp.id(f || '_comanda'), 'service', 'Corte', 5000, 1, 5000 FROM unnest(ARRAY['x', 'y']) f;
  INSERT INTO public.commissions (id, shop_id, professional_id, appointment_id, amount, status, paid_at)
  SELECT pg_temp.id(f || '_' || c), pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id(f || '_' || a), 20, s, CASE s WHEN 'paid' THEN now() END
    FROM unnest(ARRAY['x', 'y']) f, (VALUES ('c_aberta', 'a_aberta', 'pending'), ('c_respondida', 'a_respondida', 'pending'), ('c_paga', 'a_paga', 'paid'),
                                            ('c_nova', 'a_nova', 'pending')) v(c, a, s);
  INSERT INTO public.commissions (id, shop_id, professional_id, amount, status, diferenca_de)
  SELECT pg_temp.id(f || '_c_diferenca'), pg_temp.id('loja'), pg_temp.id('ana'), 5, 'pending', pg_temp.id(f || '_c_paga') FROM unnest(ARRAY['x', 'y']) f;
  INSERT INTO public.commissions (id, shop_id, professional_id, amount, status, comanda_item_id, base_centavos, percentual)
  SELECT pg_temp.id(f || '_c_item'), pg_temp.id('loja'), pg_temp.id('ana'), 20, 'pending', pg_temp.id(f || '_item'), 5000, 40 FROM unnest(ARRAY['x', 'y']) f;
  -- sessão de pacote baixada sem agendamento, e uso do clube cujo horário foi apagado: só o pacote e o clube levam à ficha
  INSERT INTO public.service_packages (id, shop_id, name, total_sessions, service_ids)
  VALUES (pg_temp.id('modelo'), pg_temp.id('loja'), 'Dois', 2, ARRAY[pg_temp.id('corte')]);
  INSERT INTO public.client_packages (id, shop_id, client_id, package_id, total_sessions, sessions_used, price_paid_cents)
  SELECT pg_temp.id(f || '_pacote'), pg_temp.id('loja'), pg_temp.id(f || '_ficha'), pg_temp.id('modelo'), 2, 1, 10000 FROM unnest(ARRAY['x', 'y']) f;
  INSERT INTO public.subscriptions (id, shop_id, client_id, plan_name, price_cents)
  SELECT pg_temp.id(f || '_clube'), pg_temp.id('loja'), pg_temp.id(f || '_ficha'), 'Clube', 6000 FROM unnest(ARRAY['x', 'y']) f;
  INSERT INTO public.commissions (id, shop_id, professional_id, amount, status, client_package_id, sessao_do_pacote, subscription_id, base_centavos, percentual, diferenca_de)
  SELECT pg_temp.id(f || '_' || c), pg_temp.id('loja'), pg_temp.id('ana'), 20, s, pg_temp.id(f || '_' || p), n, pg_temp.id(f || '_' || k), b, t, pg_temp.id(f || '_' || d)
    FROM unnest(ARRAY['x', 'y']) f, (VALUES ('c_pacote', 'pending', 'pacote', 1, NULL, 5000, 40, NULL), ('c_clube', 'paid', NULL, NULL, 'clube', 5000, 40, NULL),
                                            ('c_clube_dif', 'pending', NULL, NULL, NULL, NULL, NULL, 'c_clube')) v(c, s, p, n, k, b, t, d);

  INSERT INTO private.brizu_questionamentos_de_comissao
    (commission_id, situacao, motivo, texto, aberto_por, resposta, respondido_em, respondido_por, antes_centavos, depois_centavos)
  SELECT pg_temp.id(f || '_' || c), s, m, t, pg_temp.id('conta'), r, CASE WHEN r IS NOT NULL THEN now() END, CASE WHEN r IS NOT NULL THEN pg_temp.id('dona') END, a, d
    FROM unnest(ARRAY['x', 'y']) f, (VALUES
      ('c_aberta', 'aberto', 'outro', 'anotação secreta', NULL, NULL, NULL), ('c_respondida', 'mantida', 'valor', NULL, 'anotação secreta', NULL, NULL),
      ('c_paga', 'corrigida', NULL, NULL, 'anotação secreta', 2000, 2500), ('c_diferenca', 'aberto', 'valor', 'anotação secreta', NULL, NULL, NULL),
      ('c_clube', 'mantida', 'outro', 'anotação secreta', 'anotação secreta', NULL, NULL), ('c_pacote', 'aberto', 'outro', 'anotação secreta', NULL, NULL, NULL),
      ('c_item', 'corrigida', 'outro', 'anotação secreta', 'anotação secreta', 1500, 2000)) v(c, s, m, t, r, a, d);
  INSERT INTO private.brizu_pedidos_de_comissao (appointment_id, professional_id, situacao, texto, aberto_por, resposta, respondido_em, respondido_por)
  SELECT pg_temp.id(f || '_' || a), pg_temp.id('ana'), s, 'anotação secreta', pg_temp.id('conta'), r, CASE WHEN r IS NOT NULL THEN now() END, CASE WHEN r IS NOT NULL THEN pg_temp.id('dona') END
    FROM unnest(ARRAY['x', 'y']) f, (VALUES ('a_pedido', 'aberto', NULL), ('a_mantido', 'mantido', 'anotação secreta')) v(a, s, r);
  INSERT INTO private.brizu_comissoes_devolvidas (shop_id, comissao_id, motivo, feita_por)
  SELECT pg_temp.id('loja'), pg_temp.id(f || '_c_respondida'), 'anotação secreta', pg_temp.id('dona') FROM unnest(ARRAY['x', 'y']) f;
  INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo)
  SELECT pg_temp.id(f || '_a_livre'), pg_temp.id('loja'), e, 'completed', 'confirmed', pg_temp.id('dona'), o, m
    FROM unnest(ARRAY['x', 'y']) f, (VALUES ('status', 'desfazer_conclusao', 'anotação secreta'), ('desfazer_chegada', 'equipe', 'anotação secreta'),
                                            ('horario', 'equipe', 'atraso de 15 min')) v(e, o, m);
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.lgpd_pedidos_titular (id, shop_id, loja_nome, client_id, prazo_em, origem)
  VALUES (pg_temp.id('pedido'), pg_temp.id('loja'), 'Teste 3589', pg_temp.id('x_ficha'), now() + interval '15 days', 'conta_excluida');
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
END $$;

-- cada linha sem o texto livre: o resto não pode mudar. "motivo" do questionamento é de lista fechada, e entra na comparação
CREATE FUNCTION pg_temp.resto() RETURNS text LANGUAGE sql AS $f$
  SELECT jsonb_agg(l ORDER BY l::text)::text FROM (
    SELECT to_jsonb(t) - 'texto' - 'resposta' FROM private.brizu_questionamentos_de_comissao t JOIN ids ON ids.id = t.commission_id
    UNION ALL SELECT to_jsonb(t) - 'texto' - 'resposta' FROM private.brizu_pedidos_de_comissao t JOIN ids ON ids.id = t.appointment_id
    UNION ALL SELECT to_jsonb(t) - 'motivo' FROM private.brizu_comissoes_devolvidas t WHERE t.shop_id = pg_temp.id('loja')
    UNION ALL SELECT to_jsonb(t) - 'motivo' FROM public.appointment_status_history t WHERE t.shop_id = pg_temp.id('loja')
    UNION ALL SELECT to_jsonb(t) FROM public.commissions t WHERE t.shop_id = pg_temp.id('loja')) x(l)
$f$;
CREATE FUNCTION pg_temp.dinheiro() RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como('dona', format('SELECT (public.brizu_comissoes_resumo(%L)::jsonb - ''ate'')::text', pg_temp.id('loja')))
    || (SELECT string_agg(s || ' ' || total, ', ' ORDER BY s) FROM (SELECT status, sum(amount) FROM public.commissions WHERE shop_id = pg_temp.id('loja') GROUP BY 1) t(s, total))
$f$;
-- os textos de uma ficha, na ordem: questionamentos, pedidos, devolvida, histórico
CREATE FUNCTION pg_temp.textos(_f text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' | ',
    (SELECT string_agg(coalesce(q.texto, '-') || '/' || coalesce(q.resposta, '-'), ', ' ORDER BY i.nome) FROM private.brizu_questionamentos_de_comissao q JOIN ids i ON i.id = q.commission_id WHERE i.nome LIKE _f || '\_%'),
    (SELECT string_agg(coalesce(p.texto, '-') || '/' || coalesce(p.resposta, '-'), ', ' ORDER BY i.nome) FROM private.brizu_pedidos_de_comissao p JOIN ids i ON i.id = p.appointment_id WHERE i.nome LIKE _f || '\_%'),
    (SELECT string_agg(d.motivo, ', ') FROM private.brizu_comissoes_devolvidas d JOIN ids i ON i.id = d.comissao_id WHERE i.nome LIKE _f || '\_%'),
    (SELECT string_agg(h.motivo, ', ' ORDER BY h.evento) FROM public.appointment_status_history h WHERE h.appointment_id = pg_temp.id(_f || '_a_livre')))
$f$;

-- 1 e 2) a anonimização
CREATE TEMP TABLE antes ON COMMIT DROP AS SELECT pg_temp.resto() AS resto, pg_temp.dinheiro() AS dinheiro, pg_temp.textos('y') AS y;
SELECT pg_temp.igual('os textos antes', pg_temp.textos('x'),
  'anotação secreta/-, anotação secreta/anotação secreta, anotação secreta/-, anotação secreta/anotação secreta, anotação secreta/-, -/anotação secreta, -/anotação secreta | anotação secreta/anotação secreta, anotação secreta/- | anotação secreta | anotação secreta, atraso de 15 min, anotação secreta');
SELECT pg_temp.igual('anonimizar', public.lgpd_anonimizar_ficha(pg_temp.id('dona'), pg_temp.id('pedido')) ->> 'situacao', 'anonimizado');
SELECT pg_temp.igual('1) some cada texto da ficha', pg_temp.textos('x'),
  'Apagado/-, Apagado/Apagado, Apagado/-, Apagado/Apagado, Apagado/-, -/Apagado, -/Apagado | Apagado/Apagado, Apagado/- | Apagado | [removido], atraso de 15 min, [removido]');
SELECT pg_temp.igual('1) o resto das linhas fica igual', pg_temp.resto(), a.resto), pg_temp.igual('1) o dinheiro não muda', pg_temp.dinheiro(), a.dinheiro),
       pg_temp.igual('2) a outra ficha não muda', pg_temp.textos('y'), a.y) FROM antes a;

-- 3) o aberto continua aberto
SELECT pg_temp.igual('3) a lista da dona traz o apagado', (SELECT string_agg(DISTINCT q ->> 'texto', ', ' ORDER BY q ->> 'texto') FROM jsonb_path_query(
  pg_temp.como('dona', format('SELECT public.brizu_comissoes_lista(%L, %L, ''questioned'')::text', pg_temp.id('loja'), pg_temp.id('ana')))::jsonb, '$.**.questionamentos[*]') q
  WHERE q ->> 'situacao' = 'aberto'), 'anotação secreta, Apagado');
SELECT pg_temp.igual('3) manter responde o aberto', pg_temp.como('dona', format('SELECT public.brizu_manter_comissao(%s, ''combinado com o cliente X'') ->> ''ok''',
  (SELECT q.id FROM private.brizu_questionamentos_de_comissao q WHERE q.commission_id = pg_temp.id('x_c_aberta') AND q.situacao = 'aberto'))), 'true');
SELECT pg_temp.igual('3) corrigir responde o aberto da diferença', pg_temp.como('dona', format('SELECT public.brizu_corrigir_comissao(%L, 700, ''cliente X pagou menos'') ->> ''ok''',
  pg_temp.id('x_c_diferenca'))), 'true');
SELECT pg_temp.igual('3) responder o pedido cria a comissão', pg_temp.como('dona', format('SELECT public.brizu_responder_pedido_de_comissao(%s, ''cliente X, tudo certo'', 1000) ->> ''ok''',
  (SELECT p.id FROM private.brizu_pedidos_de_comissao p WHERE p.appointment_id = pg_temp.id('x_a_pedido') AND p.situacao = 'aberto'))), 'true');
SELECT pg_temp.igual('3) a situação andou e o texto não ficou', (SELECT string_agg(q.situacao || ' ' || q.resposta, ', ' ORDER BY i.nome)
  FROM private.brizu_questionamentos_de_comissao q JOIN ids i ON i.id = q.commission_id WHERE i.nome IN ('x_c_aberta', 'x_c_diferenca')), 'mantida Apagado, corrigida Apagado');
SELECT pg_temp.igual('3) o pedido e a comissão que nasceu dele', (SELECT p.situacao || ' ' || p.resposta || ' ' || trim_scale(c.amount) || ' ' || q.resposta
  FROM private.brizu_pedidos_de_comissao p JOIN public.commissions c ON c.appointment_id = p.appointment_id
  JOIN private.brizu_questionamentos_de_comissao q ON q.commission_id = c.id WHERE p.appointment_id = pg_temp.id('x_a_pedido')), 'criada Apagado 10 Apagado');

-- 4) o escrito depois, pelas rotinas e pela porta de baixo
SELECT pg_temp.igual('4) questionar ' || f, pg_temp.como('conta', format('SELECT public.brizu_questionar_comissao(%L, ''outro'', ''o cliente reclamou'') ->> ''ok''', pg_temp.id(f || '_c_nova'))), 'true'),
       pg_temp.igual('4) pedir ' || f, pg_temp.como('conta', format('SELECT public.brizu_pedir_comissao(%L, ''o cliente reclamou'') ->> ''ok''', pg_temp.id(f || '_a_livre'))), 'true')
  FROM unnest(ARRAY['x', 'y']) f;
INSERT INTO private.brizu_comissoes_devolvidas (shop_id, comissao_id, motivo, feita_por)
SELECT pg_temp.id('loja'), pg_temp.id(f || '_' || c), 'o cliente reclamou', pg_temp.id('dona') FROM unnest(ARRAY['x', 'y']) f, unnest(ARRAY['c_item', 'c_pacote', 'c_clube_dif']) c;
INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, para, feito_por, origem, motivo)
SELECT pg_temp.id(f || '_a_nova'), pg_temp.id('loja'), e, 'confirmed', pg_temp.id('dona'), o, 'o cliente reclamou'
  FROM unnest(ARRAY['x', 'y']) f, (VALUES ('status', 'equipe'), ('desfazer_chegada', 'equipe')) v(e, o);
UPDATE public.appointment_status_history SET origem = 'desfazer_conclusao', motivo = 'o cliente reclamou' WHERE appointment_id IN (pg_temp.id('x_a_nova'), pg_temp.id('y_a_nova')) AND evento = 'status';
SELECT pg_temp.igual('4) o que ficou na ficha ' || f, concat_ws(', ',
    (SELECT q.texto FROM private.brizu_questionamentos_de_comissao q WHERE q.commission_id = pg_temp.id(f || '_c_nova')),
    (SELECT p.texto FROM private.brizu_pedidos_de_comissao p WHERE p.appointment_id = pg_temp.id(f || '_a_livre')),
    (SELECT string_agg(d.motivo, ', ') FROM private.brizu_comissoes_devolvidas d WHERE d.comissao_id IN (pg_temp.id(f || '_c_item'), pg_temp.id(f || '_c_pacote'), pg_temp.id(f || '_c_clube_dif'))),
    (SELECT string_agg(h.motivo, ', ') FROM public.appointment_status_history h WHERE h.appointment_id = pg_temp.id(f || '_a_nova'))), certo)
  FROM (VALUES ('x', 'Apagado, Apagado, Apagado, Apagado, Apagado, [removido], [removido]'),
               ('y', 'o cliente reclamou, o cliente reclamou, o cliente reclamou, o cliente reclamou, o cliente reclamou, o cliente reclamou, o cliente reclamou')) v(f, certo);

-- 5) o profissional que sai
CREATE TEMP TABLE antes_da_saida ON COMMIT DROP AS SELECT pg_temp.resto() AS resto, pg_temp.dinheiro() AS dinheiro;
SELECT private.brizu_tirar_dados_do_profissional(pg_temp.id('conta'), pg_temp.id('dona'));
SELECT pg_temp.igual('5) nenhum texto dele nem para ele', (SELECT count(*)::text FROM (
  SELECT q.texto, q.resposta FROM private.brizu_questionamentos_de_comissao q JOIN public.commissions c ON c.id = q.commission_id WHERE c.professional_id = pg_temp.id('ana')
  UNION ALL SELECT p.texto, p.resposta FROM private.brizu_pedidos_de_comissao p WHERE p.professional_id = pg_temp.id('ana')) t
  WHERE t.texto <> 'Apagado' OR t.resposta <> 'Apagado'), '0');
SELECT pg_temp.igual('5) o resto das linhas fica igual', pg_temp.resto(), a.resto), pg_temp.igual('5) o dinheiro não muda',
  replace(pg_temp.dinheiro(), 'Profissional que saiu', 'Ana'), a.dinheiro) FROM antes_da_saida a;
SELECT pg_temp.igual('5) a dona ainda responde', pg_temp.como('dona', format('SELECT public.brizu_manter_comissao(%s, ''conferido'') ->> ''ok''',
  (SELECT q.id FROM private.brizu_questionamentos_de_comissao q WHERE q.commission_id = pg_temp.id('y_c_aberta') AND q.situacao = 'aberto'))), 'true');

-- 6) a sessão de suporte, aberta de verdade, contra cada rotina, no caminho que a API faz
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
VALUES (pg_temp.id('equipe_s'), pg_temp.id('equipe'), now(), now(), 'aal2'), (pg_temp.id('dona_s'), pg_temp.id('dona'), now(), now(), 'aal1');
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('equipe'), 'super_admin');
CREATE TEMP TABLE aberta ON COMMIT DROP AS SELECT (public.brizu_suporte_preparar(pg_temp.id('equipe'), pg_temp.id('equipe_s'), pg_temp.id('dona'), pg_temp.id('loja'), 'prova') ->> 'id')::uuid AS id;
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (pg_temp.id('suporte_s'), pg_temp.id('dona'), now(), now(), 'aal1');
SELECT public.brizu_suporte_ligar(id, pg_temp.id('suporte_s')) FROM aberta;
CREATE FUNCTION pg_temp.pela_api(_sessao text, _caminho text, _metodo text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id('dona'), 'session_id', pg_temp.id(_sessao))::text, true);
  PERFORM set_config('request.path', _caminho, true), set_config('request.method', _metodo, true), set_config('brizu.sem_suporte', '', true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.brizu_barrar_sessao_revogada();
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN v := SQLSTATE || ' ' || SQLERRM;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN v;
END $f$;
DO $$
DECLARE r record; v_quantas integer := 0;
BEGIN
  -- toda rotina que a tela alcança e que toca um destes textos: a que nascer depois entra sozinha
  FOR r IN SELECT p.proname, format('SELECT count(*) FROM public.%I(%s)', p.proname, (SELECT string_agg('NULL::' || format_type(a.t, NULL), ', ' ORDER BY a.n)
                                      FROM unnest(p.proargtypes) WITH ORDINALITY a(t, n))) AS chamada
      FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND p.prosrc ~ 'brizu_questionamentos_de_comissao|brizu_pedidos_de_comissao|brizu_comissoes_devolvidas|brizu_cancelamentos_do_pacote|brizu_devolucoes_de_balcao|appointment_status_history'
    LOOP
    v_quantas := v_quantas + 1;
    PERFORM pg_temp.igual('6) suporte em ' || r.proname, pg_temp.pela_api('suporte_s', '/rpc/' || r.proname, 'POST', r.chamada), 'PT403 suporte_nao_pode');
  END LOOP;
  -- as que devolvem os textos, com os dados de verdade: a dona lê, e o suporte na conta dela não
  FOR r IN SELECT v.nome, format('SELECT left(jsonb_agg(to_jsonb(t))::text, 1) FROM public.%I(%s) t', v.nome, v.dados) AS chamada
      FROM (VALUES ('brizu_comissoes_lista', format('%L, %L', pg_temp.id('loja'), pg_temp.id('ana'))),
                   ('brizu_sem_comissao_da_loja', format('%L', pg_temp.id('loja'))),
                   ('brizu_historico_do_atendimento', format('%L', pg_temp.id('x_a_livre'))),
                   ('brizu_devolucoes_da_comanda', format('%L', pg_temp.id('x_comanda'))),
                   ('brizu_devolucoes_do_pacote', format('%L', pg_temp.id('x_pacote'))),
                   ('brizu_cancelamentos_dos_pacotes', format('%L', pg_temp.id('loja')))) v(nome, dados)
    LOOP
    PERFORM pg_temp.igual('6) suporte com dados em ' || r.nome, pg_temp.pela_api('suporte_s', '/rpc/' || r.nome, 'POST', r.chamada), 'PT403 suporte_nao_pode');
    PERFORM pg_temp.igual('6) a dona em ' || r.nome, coalesce(pg_temp.pela_api('dona_s', '/rpc/' || r.nome, 'POST', r.chamada), '['), '[');
  END LOOP;
  PERFORM pg_temp.igual('6) as rotinas foram achadas', (v_quantas >= 13)::text, 'true');
  PERFORM pg_temp.igual('6) suporte lê o histórico direto', pg_temp.pela_api('suporte_s', '/appointment_status_history', 'GET',
    format('SELECT count(*) FROM public.appointment_status_history WHERE shop_id = %L', pg_temp.id('loja'))), '0');
  PERFORM pg_temp.igual('6) a dona lê', (pg_temp.pela_api('dona_s', '/appointment_status_history', 'GET',
    format('SELECT count(*) FROM public.appointment_status_history WHERE shop_id = %L', pg_temp.id('loja')))::integer > 0)::text, 'true');
END $$;

-- 7) a exportação e a chamada de fora
SELECT pg_temp.igual('7) baixar meus dados sem os textos', (public.exportar_dados_do_titular(pg_temp.id('conta'), '203.0.113.9', 'prova')::text ~ 'anotação secreta|reclamou')::text, 'false');
SELECT pg_temp.igual('7) fechada para ' || papel || ': ' || f, has_function_privilege(papel, f, 'EXECUTE')::text, 'false')
  FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) papel,
       unnest(ARRAY['private.brizu_tirar_textos_da_ficha(uuid)', 'private.brizu_tirar_textos_do_profissional(uuid)', 'private.brizu_ficha_ja_anonimizada(uuid,uuid)', 'private.brizu_texto_sem_ficha()']) f;

DO $$ BEGIN RAISE NOTICE 'ok: o texto das comissões some com a ficha e com quem sai'; END $$;
ROLLBACK;
