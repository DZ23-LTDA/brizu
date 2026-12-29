-- Prova da 20261124003540: "Desfazer conclusão".
--   1  ida, volta e ida de novo, por pessoas diferentes: receita, pontos, estoque e comissão iguais aos de uma conclusão só;
--   2  o rastro: motivo, quem concluiu, quem desfez; o livro guarda a receita; nenhum aviso ao cliente; segundo toque inofensivo;
--   3  prazo: ontem com menos de 3 horas ainda dá; ontem com mais de 3 horas não;
--   4  cada recusa sem efeito nenhum: comanda fechada, devolução feita e a caminho, comissão paga, pontos gastos, motivo, situação;
--   5  comanda aberta continua aberta; volta a pendente quem era pendente; sessão de pacote volta ao pacote;
--   6  quem pode: dona, sócia, administração e gerência. Os outros recebem a mesma resposta de "não existe";
--   7  desfeita, o serviço é trocado (20261124003549) e concluído de novo: uma comissão só, com o valor do serviço novo.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('owner'), ('admin'), ('manager'), ('reception'), ('professional'), ('conta'), ('estranho'), ('ex'),
  ('loja'), ('outra'), ('ana'), ('cliente'), ('corte'), ('creme'), ('modelo'), ('pacote'), ('k_fechada'), ('k_aberta'), ('nao_existe'),
  ('a1'), ('a_ontem'), ('a_antigo'), ('a_comanda'), ('a_devolvido'), ('a_caminho'), ('a_paga'), ('a_pontos'), ('a_aberta'),
  ('a_pendente'), ('a_pacote'), ('a_papel'), ('a_troca'), ('a_troca_k'), ('barba'), ('sem_taxa');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(_quem))::text, true);
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN v := '42501';
  END;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN v;
END $f$;
-- concluir é do servidor, em nome de quem clicou
CREATE FUNCTION pg_temp.concluir(_nome text, _por text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.complete_appointment_with_consumption(pg_temp.id(_nome), pg_temp.id(_por));
END $f$;
CREATE FUNCTION pg_temp.desfazer(_quem text, _nome text, _motivo text DEFAULT 'atendimento errado') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_desfazer_conclusao(%L, %L)::text', pg_temp.id(_nome), _motivo))::jsonb
$f$;
CREATE FUNCTION pg_temp.ver(_quem text, _nome text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_ver_desfazer_conclusao(%L)::text', pg_temp.id(_nome)))::jsonb
$f$;
-- tudo o que uma conclusão mexe, numa linha: situação, receitas, pontos, cashback, estoque, comissão, consumos
CREATE FUNCTION pg_temp.retrato(_nome text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' | ',
    (SELECT a.status FROM public.appointments a WHERE a.id = pg_temp.id(_nome)),
    'receita ' || (SELECT coalesce(string_agg(f.amount_cents::text, '+'), '0') FROM public.finance_entries f WHERE f.appointment_id = pg_temp.id(_nome)),
    'saldo ' || (SELECT l.points || '/' || l.cashback_cents FROM public.loyalty_accounts l WHERE l.client_id = pg_temp.id('cliente')),
    'estoque ' || (SELECT trim_scale(p.stock_qty) FROM public.products p WHERE p.id = pg_temp.id('creme')),
    'comissão ' || coalesce((SELECT string_agg(c.status || ' ' || trim_scale(c.amount), '+') FROM public.commissions c WHERE c.appointment_id = pg_temp.id(_nome)), 'nada'),
    'consumos ' || (SELECT count(*) FROM public.actual_consumptions c WHERE c.appointment_id = pg_temp.id(_nome))
      || '/' || (SELECT count(*) FROM public.appointment_consumption_runs r WHERE r.appointment_id = pg_temp.id(_nome)))
$f$;
-- uma recusa: a prévia e a rotina dizem o mesmo, e nada muda
CREATE FUNCTION pg_temp.recusa(_quem text, _nome text, _code text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_antes text := pg_temp.retrato(_nome);
BEGIN
  PERFORM pg_temp.igual(_nome || ': prévia por ' || _quem, pg_temp.ver(_quem, _nome) ->> 'code', _code);
  PERFORM pg_temp.igual(_nome || ': desfazer por ' || _quem, pg_temp.desfazer(_quem, _nome) ->> 'code', _code);
  PERFORM pg_temp.igual(_nome || ': nada mudou', pg_temp.retrato(_nome), v_antes);
END $f$;
-- a conclusão de agora passa a ser de _quando
CREATE FUNCTION pg_temp.concluido_em(_nome text, _quando timestamptz) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.appointment_status_history SET criado_em = _quando WHERE appointment_id = pg_temp.id(_nome) AND para = 'completed'
$f$;

DO $monta$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT id, '3540-' || nome || '-' || id || '@teste.invalid' FROM ids
   WHERE nome IN ('dona', 'owner', 'admin', 'manager', 'reception', 'professional', 'conta', 'estranho', 'ex');
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, plan_status, bookings_enabled, city, ramos, cashback_pct)
  SELECT pg_temp.id(l), pg_temp.id(CASE l WHEN 'loja' THEN 'dona' ELSE 'estranho' END), 'Teste 3540', 'teste-3540-' || pg_temp.id(l),
         'America/Sao_Paulo', now() + interval '20 days', 'active', true, 'Prova', ARRAY['barbearia'], 10 FROM unnest(ARRAY['loja', 'outra']) l;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT pg_temp.id('loja'), pg_temp.id(p), p::public.member_role FROM unnest(ARRAY['owner', 'admin', 'manager', 'reception', 'professional']) p;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 'owner');
  INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct)
  VALUES (pg_temp.id('ana'), pg_temp.id('loja'), 'Ana', pg_temp.id('professional'), true, 40);
  INSERT INTO public.clients (id, shop_id, name, phone, user_id) VALUES (pg_temp.id('cliente'), pg_temp.id('loja'), 'Cliente', '11955553540', pg_temp.id('conta'));
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents) VALUES (pg_temp.id('loja'), pg_temp.id('cliente'), 7, 30);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES (pg_temp.id('corte'), pg_temp.id('loja'), 'Corte', 50, 30);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, commission_pct)
  VALUES (pg_temp.id('barba'), pg_temp.id('loja'), 'Barba', 80, 30, 30), (pg_temp.id('sem_taxa'), pg_temp.id('loja'), 'Sem comissão', 60, 30, 0);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  SELECT pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id(x) FROM unnest(ARRAY['corte', 'barba', 'sem_taxa']) x;
  INSERT INTO public.products (id, shop_id, name, stock_qty) VALUES (pg_temp.id('creme'), pg_temp.id('loja'), 'Creme', 100);
  INSERT INTO public.service_consumption_templates (shop_id, service_id, product_id, expected_quantity, unit, active)
  VALUES (pg_temp.id('loja'), pg_temp.id('corte'), pg_temp.id('creme'), 2, 'ml', true);
  INSERT INTO public.service_packages (id, shop_id, name, total_sessions, service_ids)
  VALUES (pg_temp.id('modelo'), pg_temp.id('loja'), 'Dois', 2, ARRAY[pg_temp.id('corte')]);
  INSERT INTO public.client_packages (id, shop_id, client_id, package_id, total_sessions, sessions_used, price_paid_cents)
  VALUES (pg_temp.id('pacote'), pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('modelo'), 2, 1, 10000);
  INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
  SELECT pg_temp.id(v.nome), pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id('cliente'), pg_temp.id('corte'),
         now() - v.n * interval '1 hour', now() - v.n * interval '1 hour' + interval '30 minutes', v.situacao::public.appointment_status, v.preco
    FROM (VALUES ('a1', 1, 'confirmed', 50), ('a_ontem', 2, 'confirmed', 50), ('a_antigo', 3, 'confirmed', 50), ('a_comanda', 4, 'confirmed', 50),
                 ('a_devolvido', 5, 'confirmed', 50), ('a_caminho', 6, 'confirmed', 50), ('a_paga', 7, 'confirmed', 50),
                 ('a_pontos', 8, 'confirmed', 50), ('a_aberta', 9, 'confirmed', 50), ('a_pendente', 10, 'pending', 50),
                 ('a_pacote', 11, 'confirmed', 0), ('a_papel', 12, 'confirmed', 50), ('a_troca', 13, 'confirmed', 50),
                 ('a_troca_k', 14, 'confirmed', 50)) v(nome, n, situacao, preco);
  INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, origem, detalhes)
  VALUES (pg_temp.id('a_pacote'), pg_temp.id('loja'), 'pacote', 'confirmed', 'confirmed', 'equipe', jsonb_build_object('client_package_id', pg_temp.id('pacote')));
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
END $monta$;

-- 1 e 2
DO $ida_e_volta$
DECLARE v_antes text := pg_temp.retrato('a1'); v_uma text; v jsonb; h record;
BEGIN
  PERFORM pg_temp.concluir('a1', 'professional');
  v_uma := pg_temp.retrato('a1');
  PERFORM pg_temp.igual('1) uma conclusão', v_uma,
    'completed | receita 5000 | saldo 57/530 | estoque 98 | comissão pending 20 | consumos 1/1');
  PERFORM pg_temp.igual('1) prévia', pg_temp.ver('manager', 'a1')::text,
    '{"ok": true, "pacote": false, "pontos": true, "receita": true, "material": true, "pesquisa_enviada": false}');

  -- o percentual de cashback mudou no meio: sai o que entrou
  UPDATE public.shops SET cashback_pct = 90 WHERE id = pg_temp.id('loja');
  DELETE FROM public.outbox_events WHERE aggregate_id = pg_temp.id('a1');
  v := pg_temp.desfazer('manager', 'a1', '  atendimento errado ');
  PERFORM pg_temp.igual('1) resposta', v::text, '{"ok": true, "status": "confirmed", "ja_desfeita": false, "pesquisa_enviada": false}');
  PERFORM pg_temp.igual('1) desfeita', pg_temp.retrato('a1'), replace(v_antes, 'comissão nada', 'comissão canceled 20'));
  UPDATE public.shops SET cashback_pct = 10 WHERE id = pg_temp.id('loja');

  SELECT x.origem, x.motivo, x.feito_por, x.detalhes INTO h FROM public.appointment_status_history x
   WHERE x.appointment_id = pg_temp.id('a1') AND x.de = 'completed';
  PERFORM pg_temp.igual('2) histórico', concat_ws(' ', h.origem, h.motivo, h.feito_por = pg_temp.id('manager'),
    h.detalhes ->> 'concluido_por' = pg_temp.id('professional')::text, h.detalhes ->> 'receita_centavos', h.detalhes ? 'concluido_em'),
    'desfazer_conclusao atendimento errado t t 5000 t');
  PERFORM pg_temp.igual('2) o livro guarda', (SELECT string_agg(concat_ws(' ', l.motivo, l.valor_antes_cents, l.valor_depois_cents, l.feito_por = pg_temp.id('manager')), ',')
    FROM public.brizu_historico_do_livro l WHERE l.appointment_id = pg_temp.id('a1')), 'conclusao_desfeita 5000 0 t');
  PERFORM pg_temp.igual('2) nenhum aviso sai', (SELECT count(*)::text FROM public.outbox_events o
    WHERE o.aggregate_id = pg_temp.id('a1') AND o.channel IN ('whatsapp', 'push')), '0');
  PERFORM pg_temp.igual('2) a agenda do Google segue', (SELECT count(*)::text FROM public.outbox_events o
    WHERE o.aggregate_id = pg_temp.id('a1') AND o.channel = 'google_sync'), '1');
  v_antes := pg_temp.retrato('a1');
  PERFORM pg_temp.igual('2) segundo toque', pg_temp.desfazer('dona', 'a1') ->> 'ja_desfeita', 'true');
  PERFORM pg_temp.igual('2) nada mudou', pg_temp.retrato('a1'), v_antes);

  -- por OUTRA pessoa; e mais uma volta inteira
  PERFORM pg_temp.concluir('a1', 'dona');
  PERFORM pg_temp.igual('1) de novo, igual a uma só', pg_temp.retrato('a1'), v_uma);
  PERFORM pg_temp.igual('1) segunda volta', pg_temp.desfazer('dona', 'a1') ->> 'ja_desfeita', 'false');
  PERFORM pg_temp.igual('1) segunda volta: retrato', pg_temp.retrato('a1'), v_antes);
  PERFORM pg_temp.concluir('a1', 'dona');
  PERFORM pg_temp.igual('1) terceira conclusão', pg_temp.retrato('a1'), v_uma);
  PERFORM pg_temp.igual('1) o estoque fecha com os movimentos', (SELECT trim_scale(sum(CASE m.kind WHEN 'in' THEN m.quantity ELSE -m.quantity END))::text
    FROM public.stock_movements m WHERE m.product_id = pg_temp.id('creme')), '-2');
END $ida_e_volta$;

-- 3
DO $prazo$
DECLARE v_meia_noite timestamptz := date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo';
BEGIN
  -- "ontem, há menos de 3 horas" só existe de madrugada: aí o relógio da prova já serve. Fora dela, o fuso do
  -- estabelecimento é trocado por um em que a meia-noite acabou de passar
  -- o fuso só muda pela troca de fuso (003548), e só para um do Brasil; aqui é preparo da prova: põe a loja logo depois da meia-noite
  ALTER TABLE public.shops DROP CONSTRAINT shops_fuso_chk;
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET timezone = (SELECT z.name FROM pg_timezone_names z
    WHERE z.name LIKE 'Etc/GMT%' AND extract(hour FROM now() AT TIME ZONE z.name) = 0 ORDER BY z.name LIMIT 1)
   WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.concluir('a_ontem', 'dona');
  PERFORM pg_temp.concluido_em('a_ontem', now() - interval '2 hours 50 minutes');
  PERFORM pg_temp.igual('3) é outro dia', (private.brizu_dia_da_loja(pg_temp.id('loja'), now() - interval '2 hours 50 minutes')
    < private.brizu_dia_da_loja(pg_temp.id('loja'), now()))::text, 'true');
  PERFORM pg_temp.igual('3) ontem, há 2h50', pg_temp.desfazer('dona', 'a_ontem') ->> 'ok', 'true');
  PERFORM pg_temp.concluir('a_antigo', 'dona');
  PERFORM pg_temp.concluido_em('a_antigo', now() - interval '3 hours 1 minute');
  PERFORM pg_temp.recusa('dona', 'a_antigo', 'FORA_DO_PRAZO');
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET timezone = 'America/Sao_Paulo' WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  -- no mesmo dia vale o dia inteiro, mesmo há mais de 3 horas
  PERFORM pg_temp.concluido_em('a_antigo', v_meia_noite);
  PERFORM pg_temp.igual('3) no mesmo dia', pg_temp.desfazer('dona', 'a_antigo') ->> 'ok', 'true');
END $prazo$;

-- 4
DO $recusas$
DECLARE v_pag uuid := gen_random_uuid(); v_antes text;
BEGIN
  PERFORM pg_temp.concluir(n, 'dona') FROM unnest(ARRAY['a_comanda', 'a_devolvido', 'a_caminho', 'a_paga', 'a_pontos']) n;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.comandas (id, shop_id, client_id, appointment_id, status)
  VALUES (pg_temp.id('k_fechada'), pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('a_comanda'), 'closed');
  INSERT INTO public.customer_payments (id, shop_id, appointment_id, provider, method, amount_cents, refunded_cents, status)
  VALUES (gen_random_uuid(), pg_temp.id('loja'), pg_temp.id('a_devolvido'), 'STRIPE', 'CARD', 2000, 1, 'PARTIALLY_REFUNDED'),
         (v_pag, pg_temp.id('loja'), pg_temp.id('a_caminho'), 'STRIPE', 'CARD', 2000, 0, 'PAID');
  INSERT INTO public.customer_payment_refunds (payment_id, shop_id, amount_cents, status, idempotency_key)
  VALUES (v_pag, pg_temp.id('loja'), 500, 'PENDING', '3540-' || v_pag);
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.recusa('dona', 'a_comanda', 'COMANDA_FECHADA');
  PERFORM pg_temp.recusa('dona', 'a_devolvido', 'JA_DEVOLVIDO');
  PERFORM pg_temp.recusa('dona', 'a_caminho', 'JA_DEVOLVIDO');
  UPDATE public.customer_payment_refunds SET status = 'FAILED' WHERE payment_id = v_pag;
  PERFORM pg_temp.igual('4) devolução que falhou não impede', pg_temp.ver('dona', 'a_caminho') ->> 'ok', 'true');

  PERFORM pg_temp.igual('4) pagar', pg_temp.como('dona', format('SELECT public.brizu_pagar_comissoes(c.shop_id, c.professional_id, 1, round(c.amount * 100)::bigint, 0,
    gen_random_uuid(), 0, ''pix'', NULL, ARRAY[c.id]) ->> ''ok'' FROM public.commissions c WHERE c.appointment_id = %L', pg_temp.id('a_paga'))), 'true');
  PERFORM pg_temp.recusa('dona', 'a_paga', 'COMISSAO_PAGA');
  PERFORM pg_temp.recusa('manager', 'a_paga', 'FALE_COM_A_DONA');

  -- o cliente gastou: o saldo ficou menor do que o atendimento deu
  UPDATE public.loyalty_accounts SET points = 49 WHERE client_id = pg_temp.id('cliente');
  PERFORM pg_temp.recusa('dona', 'a_pontos', 'PONTOS_USADOS');
  UPDATE public.loyalty_accounts SET points = 50, cashback_cents = 499 WHERE client_id = pg_temp.id('cliente');
  PERFORM pg_temp.recusa('dona', 'a_pontos', 'PONTOS_USADOS');
  UPDATE public.loyalty_accounts SET points = 50, cashback_cents = 500 WHERE client_id = pg_temp.id('cliente');
  PERFORM pg_temp.igual('4) o saldo exato dá', pg_temp.desfazer('dona', 'a_pontos') ->> 'ok', 'true');
  PERFORM pg_temp.igual('4) e zera', (SELECT points || '/' || cashback_cents FROM public.loyalty_accounts WHERE client_id = pg_temp.id('cliente')), '0/0');
  UPDATE public.loyalty_accounts SET points = 1000, cashback_cents = 10000 WHERE client_id = pg_temp.id('cliente');

  v_antes := pg_temp.retrato('a_caminho');
  PERFORM pg_temp.igual('4) sem motivo', pg_temp.desfazer('dona', 'a_caminho', m) ->> 'code', 'MOTIVO_OBRIGATORIO')
    FROM unnest(ARRAY[NULL, '', '  ab  ', repeat('x', 501)]) m;
  PERFORM pg_temp.igual('4) nada mudou', pg_temp.retrato('a_caminho'), v_antes);
  PERFORM pg_temp.recusa('dona', 'a_aberta', 'NAO_CONCLUIDO');
  UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.recusa('dona', 'a_caminho', 'LOJA_SOMENTE_LEITURA');
  UPDATE public.shops SET suspensa_em = NULL WHERE id = pg_temp.id('loja');
END $recusas$;

-- 5
DO $casos$
BEGIN
  PERFORM pg_temp.concluir(n, 'dona') FROM unnest(ARRAY['a_aberta', 'a_pendente', 'a_pacote']) n;
  INSERT INTO public.comandas (id, shop_id, client_id, appointment_id, status)
  VALUES (pg_temp.id('k_aberta'), pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('a_aberta'), 'open');
  PERFORM pg_temp.igual('5) com comanda aberta', pg_temp.desfazer('dona', 'a_aberta') ->> 'ok', 'true');
  PERFORM pg_temp.igual('5) a comanda continua', (SELECT status FROM public.comandas WHERE id = pg_temp.id('k_aberta')), 'open');
  PERFORM pg_temp.igual('5) volta a pendente', pg_temp.desfazer('dona', 'a_pendente') ->> 'status', 'pending');
  PERFORM pg_temp.igual('5) prévia da sessão', pg_temp.ver('dona', 'a_pacote') ->> 'pacote', 'true');
  PERFORM pg_temp.igual('5) sessão', pg_temp.desfazer('dona', 'a_pacote') ->> 'ok', 'true');
  PERFORM pg_temp.igual('5) o número da sessão volta', (SELECT count(*)::text FROM private.sessoes_atendidas_do_pacote WHERE appointment_id = pg_temp.id('a_pacote')), '0');
  PERFORM pg_temp.igual('5) a reserva fica', (SELECT sessions_used::text FROM public.client_packages WHERE id = pg_temp.id('pacote')), '1');
END $casos$;

-- 6
DO $papeis$
DECLARE n text; v_pode boolean; v_antes text;
BEGIN
  FOREACH n IN ARRAY ARRAY['reception', 'professional', 'conta', 'estranho', 'ex', 'dona', 'owner', 'admin', 'manager'] LOOP
    v_pode := n IN ('dona', 'owner', 'admin', 'manager');
    IF (SELECT status <> 'completed' FROM public.appointments WHERE id = pg_temp.id('a_papel')) THEN
      PERFORM pg_temp.concluir('a_papel', 'dona');
    END IF;
    v_antes := pg_temp.retrato('a_papel');
    IF v_pode THEN
      PERFORM pg_temp.igual('6) prévia por ' || n, pg_temp.ver(n, 'a_papel') ->> 'ok', 'true');
      PERFORM pg_temp.igual('6) desfazer por ' || n, pg_temp.desfazer(n, 'a_papel') ->> 'ok', 'true');
    ELSE
      PERFORM pg_temp.igual('6) prévia por ' || n, pg_temp.ver(n, 'a_papel')::text, '{"ok": false, "code": "NAO_ENCONTRADO"}');
      PERFORM pg_temp.igual('6) desfazer por ' || n, pg_temp.desfazer(n, 'a_papel')::text, '{"ok": false, "code": "NAO_ENCONTRADO"}');
      PERFORM pg_temp.igual('6) o que não existe responde igual a ' || n, pg_temp.desfazer(n, 'nao_existe')::text, '{"ok": false, "code": "NAO_ENCONTRADO"}');
      PERFORM pg_temp.igual('6) nada mudou por ' || n, pg_temp.retrato('a_papel'), v_antes);
    END IF;
  END LOOP;
  PERFORM pg_temp.igual('6) quem executa', (SELECT string_agg(papel, ',' ORDER BY papel) FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) papel
    WHERE has_function_privilege(papel, 'public.brizu_desfazer_conclusao(uuid, text)', 'EXECUTE')
       OR has_function_privilege(papel, 'public.brizu_ver_desfazer_conclusao(uuid)', 'EXECUTE')), 'authenticated');
END $papeis$;

-- 7: trocar o serviço só com a conclusão desfeita, e concluir de novo pelo serviço que ficou
CREATE FUNCTION pg_temp.troca(_nome text, _servico text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r jsonb; v_chama constant text := format('SELECT public.brizu_trocar_servico(%L, %L, %L, true, true, %%L, %%L)::text', pg_temp.id(_nome), pg_temp.id(_servico),
    (SELECT a.service_id FROM public.appointments a WHERE a.id = pg_temp.id(_nome)));
BEGIN
  r := pg_temp.como('dona', format(v_chama, NULL, NULL))::jsonb;
  IF r ->> 'code' = 'VALOR_DIFERENTE' THEN
    r := pg_temp.como('dona', format(v_chama, 'usar', r -> 'troca'))::jsonb;
  END IF;
  RETURN coalesce(r ->> 'code', 'ok');
END $f$;
-- receita e comissão, sem o saldo e o estoque, que as outras partes já conferem
CREATE FUNCTION pg_temp.dinheiro(_nome text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' | ', x[1], x[2], x[5]) FROM string_to_array(pg_temp.retrato(_nome), ' | ') AS x
$f$;
DO $troca$
DECLARE v_antes text; r record;
BEGIN
  UPDATE public.shops SET cashback_pct = 10 WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.concluir('a_troca', 'dona');
  v_antes := pg_temp.retrato('a_troca');
  PERFORM pg_temp.igual('7) concluído não troca de serviço', pg_temp.troca('a_troca', 'barba'), 'ESTADO_INVALIDO');
  PERFORM pg_temp.igual('7) nada mudou', pg_temp.retrato('a_troca'), v_antes);
  -- quatro voltas: nenhuma soma com a anterior. No serviço sem comissão, a que fica é a cancelada da volta de antes
  FOR r IN SELECT * FROM (VALUES (1, 'barba', 'completed | receita 8000 | comissão pending 24'), (2, 'corte', 'completed | receita 5000 | comissão pending 20'),
                                 (3, 'sem_taxa', 'completed | receita 6000 | comissão canceled 20'), (4, 'barba', 'completed | receita 8000 | comissão pending 24')) v(n, servico, certo) ORDER BY n LOOP
    PERFORM pg_temp.igual('7) desfaz ' || r.n, pg_temp.desfazer('dona', 'a_troca') ->> 'ok', 'true');
    PERFORM pg_temp.igual('7) desfeita, nada pendente ' || r.n, (split_part(pg_temp.dinheiro('a_troca'), 'comissão ', 2) LIKE 'canceled %' AND pg_temp.dinheiro('a_troca') LIKE 'confirmed | receita 0 |%')::text, 'true');
    PERFORM pg_temp.igual('7) troca para ' || r.servico, pg_temp.troca('a_troca', r.servico), 'ok');
    PERFORM pg_temp.concluir('a_troca', 'manager');
    PERFORM pg_temp.igual('7) concluída como ' || r.servico, pg_temp.dinheiro('a_troca'), r.certo);
  END LOOP;

  -- com a comanda aberta no meio: o item troca junto, e fechar não soma receita nem comissão
  PERFORM pg_temp.concluir('a_troca_k', 'dona');
  PERFORM pg_temp.igual('7) desfaz a da comanda', pg_temp.desfazer('dona', 'a_troca_k') ->> 'ok', 'true');
  PERFORM pg_temp.como('dona', format('SELECT c.situacao FROM public.brizu_abrir_comanda_do_atendimento(%L, %L) c', pg_temp.id('loja'), pg_temp.id('a_troca_k')));
  PERFORM pg_temp.igual('7) troca com a comanda', pg_temp.troca('a_troca_k', 'barba'), 'ok');
  PERFORM pg_temp.concluir('a_troca_k', 'dona');
  PERFORM pg_temp.igual('7) fecha a comanda', pg_temp.como('dona', format('SELECT f.ok || '' '' || f.total_cents FROM public.dz23_close_comanda(%L, %L, ''pix'', 0, NULL, %L) f',
    pg_temp.id('loja'), (SELECT c.id FROM public.comandas c WHERE c.appointment_id = pg_temp.id('a_troca_k')), pg_temp.id('dona'))), 'true 8000');
  PERFORM pg_temp.igual('7) uma receita e uma comissão, do serviço novo', (SELECT sum(f.amount_cents) FROM public.finance_entries f LEFT JOIN public.comandas c ON c.id = f.comanda_id
      WHERE f.kind = 'income' AND pg_temp.id('a_troca_k') IN (f.appointment_id, c.appointment_id)) || ' '
    || (SELECT string_agg(k.status || ' ' || trim_scale(k.amount), '+') FROM public.commissions k LEFT JOIN public.comanda_items i ON i.id = k.comanda_item_id
          LEFT JOIN public.comandas c ON c.id = i.comanda_id WHERE pg_temp.id('a_troca_k') IN (k.appointment_id, c.appointment_id)), '8000 pending 24');
END $troca$;

ROLLBACK;
