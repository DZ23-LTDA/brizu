-- Prova da 20261124003532: comissão de atendimento comum desfeito, e o aviso de dinheiro devolvido.
--   0  CONTRAPROVA: sem o gatilho, a pendente de um atendimento desfeito continua a pagar;
--   1  pendente: cancela com o motivo; concluído de novo, a mesma linha volta com o percentual de agora, sem o motivo;
--   2  paga: valor, situação e data intactos, só a marca; concluído de novo, a marca sai e não nasce outra;
--   3  corrigida (20261124003474): a diferença por pagar sai e volta, a paga fica paga, a cancelada pela dona não volta;
--   4  percentual zerado no meio: fica cancelada e aparece em "sem comissão"; cancelada sem o motivo não é reativada;
--   5  sessão de pacote: o mesmo resultado da 20261124003179, agora com o motivo. Uso do clube (20261124003486) cobrado na segunda vez:
--      a comissão volta como a de um atendimento comum, sem a marca do clube;
--   6  devolvido: balcão de pé e online contam; desfeito, pagamento no local, comanda cancelada e outro atendimento não;
--   7  quem vê a conta: só a dona e a sócia. O profissional não a recebe, e a API não chama a rotina interna.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('owner'), ('admin'), ('manager'), ('reception'), ('professional'), ('conta'), ('estranho'), ('ex'),
  ('loja'), ('outra'), ('ana'), ('cliente'), ('corte'), ('modelo'), ('pacote'),
  ('a0'), ('a1'), ('a2'), ('a3'), ('a4'), ('a5'), ('a6'), ('a7'), ('a_legado'), ('clube'), ('a_clube'), ('k6'), ('k7');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN v := '42501';
  END;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN v;
END $f$;
-- nenhuma tela muda isto: é o servidor. Concluir de novo exige que a receita da primeira vez tenha saído, o que o botão
-- "Desfazer conclusão" (1.279) fará; aqui ela sai à mão
CREATE FUNCTION pg_temp.situacao(_nome text, _status text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _status = 'completed' THEN
    SET LOCAL session_replication_role = replica;
    DELETE FROM public.finance_entries WHERE appointment_id = pg_temp.id(_nome) AND kind = 'income';
    SET LOCAL session_replication_role = origin;
  END IF;
  UPDATE public.appointments SET status = _status::public.appointment_status WHERE id = pg_temp.id(_nome);
END $f$;
-- "situação valor motivo marca" ou "nada"
CREATE FUNCTION pg_temp.comissao(_nome text) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce((SELECT concat_ws(' ', c.status, trim_scale(c.amount), c.motivo_do_cancelamento, CASE WHEN c.desfeita_em IS NOT NULL THEN 'marcada' END)
                     FROM public.commissions c WHERE c.appointment_id = pg_temp.id(_nome)), 'nada')
$f$;
CREATE FUNCTION pg_temp.linha(_nome text) RETURNS uuid LANGUAGE sql AS $f$
  SELECT c.id FROM public.commissions c WHERE c.appointment_id = pg_temp.id(_nome)
$f$;
CREATE FUNCTION pg_temp.diferencas(_nome text) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(concat_ws(' ', d.status, trim_scale(d.amount), d.motivo_do_cancelamento, CASE WHEN d.desfeita_em IS NOT NULL THEN 'marcada' END),
                             ', ' ORDER BY d.amount), 'nenhuma')
    FROM public.commissions d WHERE d.diferenca_de = pg_temp.linha(_nome)
$f$;
CREATE FUNCTION pg_temp.pagar(_id uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.igual('pagar', pg_temp.como('dona', format('SELECT public.brizu_pagar_comissoes(c.shop_id, c.professional_id, 1,
    round(c.amount * 100)::bigint, 0, gen_random_uuid(), 0, ''pix'', NULL, ARRAY[c.id]) ->> ''ok'' FROM public.commissions c WHERE c.id = %L', _id)), 'true');
END $f$;
CREATE FUNCTION pg_temp.corrigir(_id uuid, _centavos integer) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.igual('corrigir', pg_temp.como('dona', format('SELECT public.brizu_corrigir_comissao(%L, %s, ''conferido'') ->> ''ok''', _id, _centavos)), 'true');
END $f$;
-- o item da lista, pedido como dona (com o profissional) ou pelo próprio
CREATE FUNCTION pg_temp.item(_quem text, _id uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT i FROM jsonb_array_elements(pg_temp.como(_quem, format('SELECT public.brizu_comissoes_lista(%L, %L, NULL, NULL, NULL, 100)::text',
      pg_temp.id('loja'), CASE WHEN _quem <> 'professional' THEN pg_temp.id('ana') END))::jsonb -> 'itens') i
   WHERE i ->> 'id' = _id::text
$f$;

DO $monta$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT id, '3532-' || nome || '-' || id || '@teste.invalid' FROM ids
   WHERE nome IN ('dona', 'owner', 'admin', 'manager', 'reception', 'professional', 'conta', 'estranho', 'ex');
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, plan_status, bookings_enabled, city, ramos)
  SELECT pg_temp.id(l), pg_temp.id(CASE l WHEN 'loja' THEN 'dona' ELSE 'estranho' END), 'Teste 3532', 'teste-3532-' || pg_temp.id(l),
         'America/Sao_Paulo', now() + interval '20 days', 'active', true, 'Prova', ARRAY['barbearia'] FROM unnest(ARRAY['loja', 'outra']) l;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT pg_temp.id('loja'), pg_temp.id(p), p::public.member_role FROM unnest(ARRAY['owner', 'admin', 'manager', 'reception', 'professional']) p;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'owner');
  INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct)
  VALUES (pg_temp.id('ana'), pg_temp.id('loja'), 'Ana', pg_temp.id('professional'), true, 40);
  INSERT INTO public.clients (id, shop_id, name, phone) VALUES (pg_temp.id('cliente'), pg_temp.id('loja'), 'Cliente', '11955553532');
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES (pg_temp.id('corte'), pg_temp.id('loja'), 'Corte', 50, 30);
  INSERT INTO public.service_packages (id, shop_id, name, total_sessions, service_ids)
  VALUES (pg_temp.id('modelo'), pg_temp.id('loja'), 'Dois', 2, ARRAY[pg_temp.id('corte')]);
  INSERT INTO public.client_packages (id, shop_id, client_id, package_id, total_sessions, sessions_used, price_paid_cents)
  VALUES (pg_temp.id('pacote'), pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('modelo'), 2, 1, 10000);
  INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
  SELECT pg_temp.id(v.nome), pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id('cliente'), pg_temp.id('corte'),
         now() - v.n * interval '1 day', now() - v.n * interval '1 day' + interval '30 minutes', 'confirmed', v.preco
    FROM (VALUES ('a0', 1, 50), ('a1', 2, 50), ('a2', 3, 50), ('a3', 4, 50), ('a4', 5, 50), ('a5', 6, 0), ('a6', 7, 50), ('a7', 8, 50),
                 ('a_legado', 9, 50), ('a_clube', 10, 0)) v(nome, n, preco);
  INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, origem, detalhes)
  VALUES (pg_temp.id('a5'), pg_temp.id('loja'), 'pacote', 'confirmed', 'confirmed', 'equipe', jsonb_build_object('client_package_id', pg_temp.id('pacote')));
  INSERT INTO public.subscriptions (id, shop_id, client_id, plan_name, price_cents)
  VALUES (pg_temp.id('clube'), pg_temp.id('loja'), pg_temp.id('cliente'), 'Clube', 6000);
  INSERT INTO private.usos_do_clube (appointment_id, subscription_id, periodo, numero, service_id, base_centavos, preco)
  VALUES (pg_temp.id('a_clube'), pg_temp.id('clube'), 1, 1, pg_temp.id('corte'), 6000, 50);
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
END $monta$;

DO $prova$
DECLARE v_linha uuid; v_paga timestamptz; v_dif uuid;
BEGIN
  -- 0
  ALTER TABLE public.appointments DISABLE TRIGGER zy_comissao_segue_o_atendimento;
  PERFORM pg_temp.situacao('a0', 'completed'); PERFORM pg_temp.situacao('a0', 'confirmed');
  PERFORM pg_temp.igual('0) sem o gatilho', pg_temp.comissao('a0'), 'pending 20');
  ALTER TABLE public.appointments ENABLE TRIGGER zy_comissao_segue_o_atendimento;

  -- 1
  PERFORM pg_temp.situacao('a1', 'completed');
  v_linha := pg_temp.linha('a1');
  PERFORM pg_temp.igual('1) nasce', pg_temp.comissao('a1'), 'pending 20');
  PERFORM pg_temp.situacao('a1', 'confirmed');
  PERFORM pg_temp.igual('1) desfeita', pg_temp.comissao('a1'), 'canceled 20 atendimento_desfeito');
  PERFORM pg_temp.igual('1) o profissional lê o motivo', pg_temp.item('professional', v_linha) ->> 'cancelada_porque', 'atendimento_desfeito');
  PERFORM pg_temp.situacao('a1', 'canceled');
  PERFORM pg_temp.igual('1) de desfeita a cancelada, nada muda', pg_temp.comissao('a1'), 'canceled 20 atendimento_desfeito');
  UPDATE public.professionals SET commission_pct = 50 WHERE id = pg_temp.id('ana');
  PERFORM pg_temp.situacao('a1', 'completed');
  PERFORM pg_temp.igual('1) concluída de novo', pg_temp.comissao('a1') || ' ' || (pg_temp.linha('a1') = v_linha), 'pending 25 true');
  UPDATE public.professionals SET commission_pct = 40 WHERE id = pg_temp.id('ana');

  -- 2
  PERFORM pg_temp.situacao('a2', 'completed');
  v_linha := pg_temp.linha('a2');
  PERFORM pg_temp.pagar(v_linha);
  SELECT paid_at INTO v_paga FROM public.commissions WHERE id = v_linha;
  PERFORM pg_temp.situacao('a2', 'no_show');
  PERFORM pg_temp.igual('2) paga e desfeita', pg_temp.comissao('a2'), 'paid 20 marcada');
  PERFORM pg_temp.igual('2) a dona vê a marca', pg_temp.item('dona', v_linha) ->> 'desfeita', 'true');
  PERFORM pg_temp.situacao('a2', 'completed');
  PERFORM pg_temp.igual('2) concluída de novo', pg_temp.comissao('a2') || ' ' || (pg_temp.linha('a2') = v_linha), 'paid 20 true');
  PERFORM pg_temp.igual('2) data do pagamento', (SELECT (paid_at = v_paga)::text FROM public.commissions WHERE id = v_linha), 'true');

  -- 3: paga 20; corrigida para 24 (diferença 4, paga); para 27 (diferença 3); para 30 (a de 3 sai, entra a de 6)
  PERFORM pg_temp.situacao('a3', 'completed');
  v_linha := pg_temp.linha('a3');
  PERFORM pg_temp.pagar(v_linha);
  PERFORM pg_temp.corrigir(v_linha, 2400);
  SELECT id INTO v_dif FROM public.commissions WHERE diferenca_de = v_linha;
  PERFORM pg_temp.pagar(v_dif);
  PERFORM pg_temp.corrigir(v_linha, 2700);
  -- baixar de volta tira a diferença de 3, que não pode voltar com o atendimento
  PERFORM pg_temp.corrigir(v_linha, 2400);
  PERFORM pg_temp.corrigir(v_linha, 3000);
  PERFORM pg_temp.igual('3) antes', pg_temp.diferencas('a3'), 'canceled 3, paid 4, pending 6');
  PERFORM pg_temp.situacao('a3', 'confirmed');
  PERFORM pg_temp.igual('3) desfeita', pg_temp.comissao('a3') || ' | ' || pg_temp.diferencas('a3'),
    'paid 20 marcada | canceled 3, paid 4 marcada, canceled 6 atendimento_desfeito marcada');
  PERFORM pg_temp.situacao('a3', 'completed');
  PERFORM pg_temp.igual('3) concluída de novo', pg_temp.comissao('a3') || ' | ' || pg_temp.diferencas('a3'), 'paid 20 | canceled 3, paid 4, pending 6');

  -- 4
  PERFORM pg_temp.situacao('a4', 'completed'); PERFORM pg_temp.situacao('a4', 'confirmed');
  UPDATE public.professionals SET commission_pct = 0 WHERE id = pg_temp.id('ana');
  PERFORM pg_temp.situacao('a4', 'completed');
  PERFORM pg_temp.igual('4) percentual zerado', pg_temp.comissao('a4'), 'canceled 20 atendimento_desfeito');
  PERFORM pg_temp.igual('4) aparece em sem comissão', (SELECT count(*)::text
    FROM jsonb_array_elements(pg_temp.como('professional', format('SELECT public.brizu_sem_comissao_minhas(%L)::text', pg_temp.id('loja')))::jsonb -> 'itens') i
   WHERE i ->> 'atendimento' = pg_temp.id('a4')::text), '1');
  UPDATE public.professionals SET commission_pct = 40 WHERE id = pg_temp.id('ana');
  INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status)
  VALUES (pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id('a_legado'), 9, 'canceled');
  PERFORM pg_temp.situacao('a_legado', 'completed');
  PERFORM pg_temp.igual('4) cancelada sem o motivo', pg_temp.comissao('a_legado'), 'canceled 9');

  -- 5
  PERFORM pg_temp.situacao('a5', 'completed');
  PERFORM pg_temp.igual('5) sessão', pg_temp.comissao('a5'), 'pending 20');
  PERFORM pg_temp.situacao('a5', 'confirmed');
  PERFORM pg_temp.igual('5) desfeita', pg_temp.comissao('a5') || ' ' || (SELECT count(*) FROM private.sessoes_atendidas_do_pacote WHERE appointment_id = pg_temp.id('a5')),
    'canceled 20 atendimento_desfeito 0');
  PERFORM pg_temp.situacao('a5', 'completed');
  PERFORM pg_temp.igual('5) de novo', pg_temp.comissao('a5') || ' ' || (SELECT sessao_do_pacote FROM public.commissions WHERE appointment_id = pg_temp.id('a5')), 'pending 20 1');

  PERFORM pg_temp.situacao('a_clube', 'completed');
  PERFORM pg_temp.igual('5) clube', pg_temp.comissao('a_clube') || ' ' || (SELECT subscription_id = pg_temp.id('clube') FROM public.commissions WHERE appointment_id = pg_temp.id('a_clube')), 'pending 24 true');
  PERFORM pg_temp.situacao('a_clube', 'confirmed');
  PERFORM pg_temp.igual('5) clube desfeito', pg_temp.comissao('a_clube'), 'canceled 24 atendimento_desfeito');
  -- o clube não cobre mais (a assinatura da prova não tem benefício): o preço voltou, e a comissão é a comum
  PERFORM pg_temp.situacao('a_clube', 'completed');
  PERFORM pg_temp.igual('5) cobrado na segunda vez', pg_temp.comissao('a_clube') || ' ' || (SELECT subscription_id IS NULL AND base_centavos IS NULL
    FROM public.commissions WHERE appointment_id = pg_temp.id('a_clube')), 'pending 20 true');

  -- 6
  PERFORM pg_temp.situacao('a6', 'completed'); PERFORM pg_temp.situacao('a7', 'completed');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.comandas (id, shop_id, client_id, appointment_id, status) VALUES
    (pg_temp.id('k6'), pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('a6'), 'closed'),
    (pg_temp.id('k7'), pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('a7'), 'canceled');
  INSERT INTO private.brizu_devolucoes_de_balcao (id, shop_id, comanda_id, receita_id, lancamento_id, valor_cents, forma, feita_em, desfeita_em)
  SELECT gen_random_uuid(), pg_temp.id('loja'), pg_temp.id(v.k), gen_random_uuid(), gen_random_uuid(), v.valor, 'pix', now(), CASE WHEN v.desfeita THEN now() END
    FROM (VALUES ('k6', 1000, false), ('k6', 700, true), ('k7', 900, false)) v(k, valor, desfeita);
  INSERT INTO public.customer_payments (shop_id, appointment_id, provider, method, amount_cents, refunded_cents, status)
  VALUES (pg_temp.id('loja'), pg_temp.id('a6'), 'STRIPE', 'CARD', 2000, 500, 'PARTIALLY_REFUNDED'),
         (pg_temp.id('loja'), pg_temp.id('a6'), 'LOCAL', 'LOCAL', 2000, 300, 'PARTIALLY_REFUNDED');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.igual('6) devolvido', pg_temp.item('dona', pg_temp.linha('a6')) ->> 'devolvido_centavos', '1500');
  PERFORM pg_temp.igual('6) comanda cancelada', pg_temp.item('dona', pg_temp.linha('a7')) ->> 'devolvido_centavos', '0');
  PERFORM pg_temp.igual('6) devolver não muda a comissão', pg_temp.comissao('a6'), 'pending 20');
  PERFORM pg_temp.igual('6) conta de pagar', pg_temp.como('dona', format('SELECT public.brizu_comissoes_resumo(%L) #>> ''{profissionais,0,pendentes_com_devolucao}''',
    pg_temp.id('loja'))), '1');
  PERFORM pg_temp.pagar(pg_temp.linha('a6'));
  PERFORM pg_temp.corrigir(pg_temp.linha('a6'), 2500);
  PERFORM pg_temp.igual('6) a diferença leva o aviso da origem', (SELECT pg_temp.item('dona', d.id) ->> 'devolvido_centavos'
    FROM public.commissions d WHERE d.diferenca_de = pg_temp.linha('a6')), '1500');
  PERFORM pg_temp.igual('6) a paga sai da conta, a diferença entra', pg_temp.como('dona',
    format('SELECT public.brizu_comissoes_resumo(%L) #>> ''{profissionais,0,pendentes_com_devolucao}''', pg_temp.id('loja'))), '1');
END $prova$;

-- 7
DO $papeis$
DECLARE n text; v_dona boolean;
BEGIN
  FOREACH n IN ARRAY ARRAY['dona', 'owner', 'admin', 'manager', 'reception', 'professional', 'conta', 'estranho', 'ex'] LOOP
    v_dona := n IN ('dona', 'owner');
    PERFORM pg_temp.igual('7) lista da Ana pedida por ' || n, (pg_temp.como(n, format('SELECT public.brizu_comissoes_lista(%L, %L)::text',
      pg_temp.id('loja'), pg_temp.id('ana'))) <> '42501')::text, v_dona::text);
    PERFORM pg_temp.igual('7) resumo pedido por ' || n, (pg_temp.como(n, format('SELECT public.brizu_comissoes_resumo(%L)::text',
      pg_temp.id('loja'))) <> '42501')::text, v_dona::text);
  END LOOP;
  PERFORM pg_temp.igual('7) o profissional não recebe a conta', pg_temp.item('professional', pg_temp.linha('a6')) ->> 'devolvido_centavos', NULL);
  PERFORM pg_temp.igual('7) a linha dele chega', (pg_temp.item('professional', pg_temp.linha('a6')) IS NOT NULL)::text, 'true');
  PERFORM pg_temp.igual('7) a API não chama', (SELECT count(*)::text FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) papel
    WHERE has_function_privilege(papel, 'private.brizu_devolvido_da_comissao(uuid, uuid)', 'EXECUTE')), '0');
END $papeis$;

ROLLBACK;
