-- Trocar só o serviço do atendimento (migração 20261124003549), pela API de verdade.
--   1) sem comanda: pergunta antes de gravar, manter e usar, mesma troca de novo, troca feita por outra pessoa;
--   2) comanda aberta, UMA e DUAS trocas seguidas: sem clube; coberto, não, não; coberto, não, coberto; não, coberto, não.
--      Sempre um item só (nenhum se coberto), com o nome, o preço e o total certos, e o saldo do clube certo;
--   3) o que a equipe incluiu na comanda não sai na troca;
--   4) dinheiro: pago menor ou igual ao novo valor troca e diz quanto falta; pago maior, a combinar, em andamento, devolução,
--      consulta e contestação recusam;
--   5) recusas sem efeito: comanda fechada, item mudado à mão, pacote, prêmio, serviço inativo, de outra loja ou que o
--      profissional não faz, horário seguinte ocupado;
--   6) papéis: dona, sócia, administração, gerência e recepção trocam; profissional, cliente, quem saiu, estranho, outra dona e
--      anon não;
--   7) o histórico diz quem trocou e o valor; um aviso por troca, nenhum na recusa;
--   8) o cliente já chegou: a comanda aberta cobra só o serviço novo, o sinal pago segue valendo, e o concluído recusa;
--   9) coberto pelo clube e já concluído: desfeita a conclusão (20261124003540), trocar o serviço e concluir de novo deixa uma
--      comissão só, a do serviço que ficou, com e sem o clube;
--  10) duas pessoas: repetir um pedido que já valeu não grava nem avisa, e nunca desfaz a troca feita por outra pessoa no meio.
-- Roda numa transação e DESFAZ tudo, como supabase_admin. Só em banco local/de teste: npm run test:db-local
BEGIN;

-- quem roda precisa poder trocar de sessão (supabase_admin). Sem isso a prova para aqui, em vez de seguir e culpar outra coisa
SET LOCAL SESSION AUTHORIZATION authenticator;
RESET SESSION AUTHORIZATION;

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
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo;
  END IF;
END $f$;
-- chama como a pessoa, com o papel da API
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', CASE _quem WHEN 'anon' THEN '{"role":"anon"}'
    ELSE jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(_quem))::text END, true);
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticator';
  EXECUTE format('SET LOCAL ROLE %I', CASE _quem WHEN 'anon' THEN 'anon' ELSE 'authenticated' END);
  EXECUTE _sql INTO r;
  RESET SESSION AUTHORIZATION;
  RETURN r;
EXCEPTION WHEN insufficient_privilege THEN
  RESET SESSION AUTHORIZATION;
  RETURN jsonb_build_object('code', '42501');
END $f$;
CREATE FUNCTION pg_temp.pedir(_quem text, _atendimento text, _servico text, _valor text DEFAULT NULL, _visto jsonb DEFAULT NULL,
                              _viu text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql AS $f$
  -- sem _viu, a tela está em dia: mostra o serviço de agora
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_trocar_servico(%L, %L, %L, true, true, %L, %L)', a.id, pg_temp.id(_servico),
    coalesce(pg_temp.id(_viu), a.service_id), _valor, _visto)) FROM public.appointments AS a WHERE a.id = pg_temp.id(_atendimento)
$f$;
-- a troca inteira, como a tela: pede, lê a pergunta e responde
CREATE FUNCTION pg_temp.trocar(_atendimento text, _servico text, _valor text, _quem text DEFAULT 'recepcao') RETURNS text
LANGUAGE plpgsql AS $f$
DECLARE r jsonb := pg_temp.pedir(_quem, _atendimento, _servico);
BEGIN
  IF r ->> 'code' = 'VALOR_DIFERENTE' THEN
    r := pg_temp.pedir(_quem, _atendimento, _servico,
           CASE WHEN (r #>> '{troca,muda_valor}')::boolean THEN _valor ELSE 'manter' END, r -> 'troca');
  END IF;
  RETURN coalesce(r ->> 'code', 'ok');
END $f$;
-- "Barba 40 30min | Barba 4000 = 4000 | usos 0"
CREATE FUNCTION pg_temp.foto(_atendimento text) RETURNS text LANGUAGE sql AS $f$
  SELECT (SELECT s.name FROM public.services s WHERE s.id = a.service_id) || ' ' || trim_scale(a.price)
         || CASE WHEN a.preco_a_confirmar THEN ' a confirmar' ELSE '' END
         || ' ' || (extract(epoch FROM a.ends_at - a.starts_at) / 60)::integer || 'min | '
         || coalesce((SELECT coalesce((SELECT string_agg(i.name || ' ' || i.total_cents, ', ' ORDER BY i.name, i.total_cents)
                                         FROM public.comanda_items i WHERE i.comanda_id = c.id), 'sem item') || ' = ' || c.total_cents
                        FROM public.comandas c WHERE c.appointment_id = a.id AND c.status <> 'canceled'), 'sem comanda')
         || ' | usos ' || (SELECT count(*) FROM private.usos_do_clube u WHERE u.appointment_id = a.id)
    FROM public.appointments a WHERE a.id = pg_temp.id(_atendimento)
$f$;
-- grava como o banco por dentro. Um horário por atendimento, com folga de 3 horas
CREATE TEMP SEQUENCE vez;
CREATE FUNCTION pg_temp.marcar(_nome text, _servico text, _cliente text DEFAULT 'caio') RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v uuid; v_inicio timestamptz := date_trunc('hour', now()) + nextval('pg_temp.vez') * interval '3 hours';
BEGIN
  INSERT INTO public.appointments (shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
  SELECT pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id(_cliente), s.id, v_inicio,
         v_inicio + make_interval(mins => s.duration_minutes), 'confirmed', s.price
    FROM public.services s WHERE s.id = pg_temp.id(_servico) RETURNING id INTO v;
  INSERT INTO ids VALUES (_nome, v);
END $f$;
CREATE FUNCTION pg_temp.abrir(_nome text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE r jsonb := pg_temp.como('recepcao', format('SELECT to_jsonb(c) FROM public.brizu_abrir_comanda_do_atendimento(%L, %L) c',
                                                  pg_temp.id('loja'), pg_temp.id(_nome)));
BEGIN
  PERFORM pg_temp.igual('abrir a comanda de ' || _nome, r ->> 'situacao', 'nova');
  INSERT INTO ids VALUES ('comanda de ' || _nome, (r ->> 'comanda_id')::uuid);
END $f$;
CREATE FUNCTION pg_temp.pagar(_nome text, _centavos integer, _status text DEFAULT 'PAID') RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  -- sem gatilhos: a prova é da troca, não da cobrança
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customer_payments (shop_id, appointment_id, amount_cents, method, status, provider, provider_payment_id)
  VALUES (pg_temp.id('loja'), pg_temp.id(_nome), _centavos, 'CARD', _status, 'STRIPE', 'pi_prova_' || gen_random_uuid())
  RETURNING id INTO v;
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES ('pagamento de ' || _nome, v);
END $f$;
-- a recusa não pode mudar nada nem avisar ninguém
CREATE FUNCTION pg_temp.recusa(_nome text, _servico text, _codigo text, _valor text DEFAULT 'usar') RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_foto text := pg_temp.foto(_nome); v_eventos bigint := (SELECT count(*) FROM public.domain_events);
BEGIN
  PERFORM pg_temp.igual(_nome || ' para ' || _servico, pg_temp.trocar(_nome, _servico, _valor), _codigo);
  PERFORM pg_temp.igual(_nome || ' ficou como estava', pg_temp.foto(_nome), v_foto);
  PERFORM pg_temp.igual(_nome || ' sem aviso', (SELECT count(*) FROM public.domain_events)::text, v_eventos::text);
END $f$;

DO $monta$
DECLARE n text; x record; v uuid; v_loja uuid;
BEGIN
  FOREACH n IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'ex_recepcao', 'ana_conta', 'caio_conta', 'estranho', 'dona_b', 'p1'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
  END LOOP;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT i.id, 'prova-servico-' || i.id || '@teste.invalid' FROM ids i WHERE i.nome <> 'p1';
  FOREACH n IN ARRAY ARRAY['loja_b', 'loja'] LOOP
    INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
    VALUES (ARRAY['barbearia'], pg_temp.id(CASE n WHEN 'loja' THEN 'dona' ELSE 'dona_b' END), 'Prova ' || n,
            'prova-servico-' || replace(gen_random_uuid()::text, '-', ''), 'active', now() + interval '10 days', 'America/Sao_Paulo')
    RETURNING id INTO v_loja;
    INSERT INTO ids VALUES (n, v_loja);
  END LOOP;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('ex_recepcao'), 'reception'), (v_loja, pg_temp.id('gerente'), 'manager'),
    (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('ana_conta'), 'professional'),
    (pg_temp.id('loja_b'), pg_temp.id('dona_b'), 'owner') ON CONFLICT DO NOTHING;
  DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = pg_temp.id('ex_recepcao');
  INSERT INTO public.professionals (shop_id, name, active, user_id) VALUES (v_loja, 'Ana', true, pg_temp.id('ana_conta')) RETURNING id INTO v;
  INSERT INTO ids VALUES ('ana', v);
  FOR x IN SELECT * FROM (VALUES
      ('Corte', 80, 30, 'fixo', true, true), ('Barba', 40, 30, 'fixo', true, true), ('Luzes', 200, 90, 'fixo', true, true),
      ('Escova', 80, 30, 'fixo', true, true), ('Química', 100, 30, 'a_partir_de', true, true),
      ('Consulta', 0, 30, 'a_combinar', true, true), ('Brinde', 0, 30, 'fixo', true, true),
      ('Antigo', 80, 30, 'fixo', false, true), ('Unha', 50, 30, 'fixo', true, false)
    ) t(nome, preco, minutos, tipo, ativo, da_ana) LOOP
    INSERT INTO public.services (shop_id, name, price, duration_minutes, preco_tipo, active)
    VALUES (v_loja, x.nome, x.preco, x.minutos, x.tipo, x.ativo) RETURNING id INTO v;
    INSERT INTO ids VALUES (x.nome, v);
    IF x.da_ana THEN
      INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, pg_temp.id('ana'), v);
    END IF;
  END LOOP;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (pg_temp.id('loja_b'), 'De B', 80, 30) RETURNING id INTO v;
  INSERT INTO ids VALUES ('De B', v);
  -- a Bruna tem clube; o Caio, não
  FOR x IN SELECT * FROM (VALUES ('bruna', '11955550001', NULL), ('caio', '11955550002', 'caio_conta')) t(nome, fone, conta) LOOP
    INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja, initcap(x.nome), x.fone, pg_temp.id(x.conta)) RETURNING id INTO v;
    INSERT INTO ids VALUES (x.nome, v);
  END LOOP;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.subscription_plans (shop_id, name, price_cents, billing_cycle, active, benefits)
  VALUES (v_loja, 'Clube prova', 9000, 'monthly', true, jsonb_build_array(
    jsonb_build_object('service_id', pg_temp.id('Corte'), 'quantidade', 20))) RETURNING id INTO v;
  INSERT INTO ids VALUES ('plano', v);
  PERFORM pg_temp.igual('a Bruna entra no clube', pg_temp.como('recepcao', format(
    'SELECT public.brizu_incluir_no_clube(%L, %L, %L, %L, %L)', v_loja, pg_temp.id('bruna'), v, 'pix', pg_temp.id('p1'))) ->> 'ok', 'true');
END $monta$;

-- 1) sem comanda
DO $sem_comanda$
DECLARE r jsonb; v_visto jsonb;
BEGIN
  PERFORM pg_temp.marcar('a1', 'Corte');
  r := pg_temp.pedir('recepcao', 'a1', 'Barba');
  v_visto := r -> 'troca';
  PERFORM pg_temp.igual('1) pergunta', r ->> 'code', 'VALOR_DIFERENTE');
  PERFORM pg_temp.igual('1) os dois valores', (v_visto ->> 'valor_atual')::numeric::integer || ' ' || (v_visto ->> 'valor_novo')::numeric::integer, '80 40');
  PERFORM pg_temp.igual('1) nada mudou', pg_temp.foto('a1'), 'Corte 80 30min | sem comanda | usos 0');
  PERFORM pg_temp.igual('1) usar', pg_temp.pedir('recepcao', 'a1', 'Barba', 'usar', v_visto) ->> 'ok', 'true');
  PERFORM pg_temp.igual('1) trocou', pg_temp.foto('a1'), 'Barba 40 30min | sem comanda | usos 0');
  PERFORM pg_temp.igual('1) de novo é a mesma troca', pg_temp.pedir('recepcao', 'a1', 'Barba', 'usar', v_visto) ->> 'idempotente', 'true');
  PERFORM pg_temp.igual('1) outra pessoa escolheu manter', pg_temp.pedir('dona', 'a1', 'Barba', 'manter', v_visto) ->> 'code', 'JA_TROCADO');
  -- o preço mudou entre a pergunta e a resposta
  v_visto := pg_temp.pedir('recepcao', 'a1', 'Luzes') -> 'troca';
  UPDATE public.services SET price = 210 WHERE id = pg_temp.id('Luzes');
  PERFORM pg_temp.igual('1) o que ela viu já não vale', pg_temp.pedir('recepcao', 'a1', 'Luzes', 'usar', v_visto) ->> 'code', 'VALOR_DIFERENTE');
  UPDATE public.services SET price = 200 WHERE id = pg_temp.id('Luzes');
  PERFORM pg_temp.igual('1) mais longo e manter', pg_temp.trocar('a1', 'Luzes', 'manter'), 'ok');
  PERFORM pg_temp.igual('1) fica o combinado', pg_temp.foto('a1'), 'Luzes 40 90min | sem comanda | usos 0');
  PERFORM pg_temp.igual('1) a combinar', pg_temp.trocar('a1', 'Consulta', 'usar'), 'ok');
  PERFORM pg_temp.igual('1) valor por confirmar', pg_temp.foto('a1'), 'Consulta 0 a confirmar 30min | sem comanda | usos 0');
  -- mesmo valor e mesma duração: não há o que perguntar
  PERFORM pg_temp.marcar('a2', 'Corte');
  PERFORM pg_temp.igual('1) direto', pg_temp.pedir('recepcao', 'a2', 'Escova') ->> 'ok', 'true');
  PERFORM pg_temp.igual('1) só o serviço', pg_temp.foto('a2'), 'Escova 80 30min | sem comanda | usos 0');
  -- já começou: o cliente mudou de ideia na cadeira
  PERFORM pg_temp.marcar('a3', 'Corte');
  UPDATE public.appointments SET starts_at = now() - interval '10 minutes', ends_at = now() + interval '20 minutes' WHERE id = pg_temp.id('a3');
  PERFORM pg_temp.igual('1) já começou', pg_temp.trocar('a3', 'Barba', 'usar'), 'ok');
END $sem_comanda$;

-- 2) e 3) comanda aberta, uma troca e outra em cima
DO $comanda$
DECLARE x record; v_antes bigint;
BEGIN
  FOR x IN SELECT * FROM (VALUES
      ('sem clube', 'caio', 'Corte', 'Corte 80 30min | Corte 8000 = 8000 | usos 0',
        'Barba', 'usar', 'Barba 40 30min | Barba 4000 = 4000 | usos 0',
        'Luzes', 'usar', 'Luzes 200 90min | Luzes 20000 = 20000 | usos 0'),
      ('sem clube, ida e volta', 'caio', 'Corte', 'Corte 80 30min | Corte 8000 = 8000 | usos 0',
        'Barba', 'manter', 'Barba 80 30min | Barba 8000 = 8000 | usos 0',
        'Corte', 'usar', 'Corte 80 30min | Corte 8000 = 8000 | usos 0'),
      ('coberto, não, não', 'bruna', 'Corte', 'Corte 0 30min | sem item = 0 | usos 1',
        'Barba', 'usar', 'Barba 40 30min | Barba 4000 = 4000 | usos 0',
        'Luzes', 'manter', 'Luzes 40 90min | Luzes 4000 = 4000 | usos 0'),
      ('coberto, não, coberto', 'bruna', 'Corte', 'Corte 0 30min | sem item = 0 | usos 1',
        'Barba', 'manter', 'Barba 80 30min | Barba 8000 = 8000 | usos 0',
        'Corte', 'usar', 'Corte 0 30min | sem item = 0 | usos 1'),
      ('não, coberto, não', 'bruna', 'Barba', 'Barba 40 30min | Barba 4000 = 4000 | usos 0',
        'Corte', 'usar', 'Corte 0 30min | sem item = 0 | usos 1',
        'Luzes', 'usar', 'Luzes 200 90min | Luzes 20000 = 20000 | usos 0'),
      -- sem cuidado, o gatilho do clube devolveria os 80 do corte
      ('coberto, de graça, não', 'bruna', 'Corte', 'Corte 0 30min | sem item = 0 | usos 1',
        'Brinde', 'usar', 'Brinde 0 30min | sem item = 0 | usos 0',
        'Barba', 'usar', 'Barba 40 30min | Barba 4000 = 4000 | usos 0')
    ) t(nome, cliente, s0, f0, s1, v1, f1, s2, v2, f2) LOOP
    PERFORM pg_temp.marcar(x.nome, x.s0, x.cliente);
    PERFORM pg_temp.abrir(x.nome);
    PERFORM pg_temp.igual('2) ' || x.nome || ', aberta', pg_temp.foto(x.nome), x.f0);
    v_antes := (SELECT count(*) FROM public.domain_events WHERE aggregate_id = pg_temp.id(x.nome));
    PERFORM pg_temp.igual('2) ' || x.nome || ', 1ª', pg_temp.trocar(x.nome, x.s1, x.v1), 'ok');
    PERFORM pg_temp.igual('2) ' || x.nome || ', depois da 1ª', pg_temp.foto(x.nome), x.f1);
    PERFORM pg_temp.igual('2) ' || x.nome || ', 2ª', pg_temp.trocar(x.nome, x.s2, x.v2), 'ok');
    PERFORM pg_temp.igual('2) ' || x.nome || ', depois da 2ª', pg_temp.foto(x.nome), x.f2);
    PERFORM pg_temp.igual('2) ' || x.nome || ', um aviso por troca',
      ((SELECT count(*) FROM public.domain_events WHERE aggregate_id = pg_temp.id(x.nome)) - v_antes)::text, '2');
  END LOOP;

  -- a comanda só cobra valor definido: a partir de e a combinar entram pelo valor que já valia
  PERFORM pg_temp.marcar('c1', 'Corte');
  PERFORM pg_temp.abrir('c1');
  PERFORM pg_temp.igual('2) a partir de na comanda', pg_temp.trocar('c1', 'Química', 'usar'), 'ok');
  PERFORM pg_temp.igual('2) fica o valor atual', pg_temp.foto('c1'), 'Química 80 30min | Química 8000 = 8000 | usos 0');

  -- 3) o corte do acompanhante e o produto ficam
  PERFORM pg_temp.marcar('c2', 'Corte');
  PERFORM pg_temp.abrir('c2');
  PERFORM pg_temp.como('recepcao', format($q$WITH i AS (INSERT INTO public.comanda_items
      (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
      VALUES (%L, %L, 'service', %L, 'Corte', 8000, 1, 8000), (%1$L, %2$L, 'other', NULL, 'Pomada', 2500, 1, 2500) RETURNING 1)
    SELECT to_jsonb(count(*)) FROM i$q$, pg_temp.id('comanda de c2'), pg_temp.id('loja'), pg_temp.id('Corte')));
  PERFORM pg_temp.igual('3) troca', pg_temp.trocar('c2', 'Barba', 'usar'), 'ok');
  PERFORM pg_temp.igual('3) um corte só saiu', pg_temp.foto('c2'),
    'Barba 40 30min | Barba 4000, Corte 8000, Pomada 2500 = 14500 | usos 0');
  -- o acompanhante já tem o mesmo serviço: o clube não cobre, a troca cobra, e a equipe é avisada. Sem clube, sem aviso
  FOR x IN SELECT * FROM (VALUES ('c3', 'bruna', 'true'), ('c4', 'caio', 'false')) t(nome, cliente, avisa) LOOP
    PERFORM pg_temp.marcar(x.nome, 'Barba', x.cliente);
    PERFORM pg_temp.abrir(x.nome);
    PERFORM pg_temp.como('recepcao', format($q$WITH i AS (INSERT INTO public.comanda_items
        (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
        VALUES (%L, %L, 'service', %L, 'Corte', 8000, 1, 8000) RETURNING 1)
      SELECT to_jsonb(count(*)) FROM i$q$, pg_temp.id('comanda de ' || x.nome), pg_temp.id('loja'), pg_temp.id('Corte')));
    PERFORM pg_temp.igual('3) ' || x.nome || ', conferir o clube', pg_temp.pedir('recepcao', x.nome, 'Corte', 'usar',
      pg_temp.pedir('recepcao', x.nome, 'Corte') -> 'troca') ->> 'conferir_clube', x.avisa);
    PERFORM pg_temp.igual('3) ' || x.nome || ', cobra os dois', pg_temp.foto(x.nome),
      'Corte 80 30min | Corte 8000, Corte 8000 = 16000 | usos 0');
  END LOOP;
END $comanda$;

-- 4) dinheiro
DO $dinheiro$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.marcar('d1', 'Barba');
  PERFORM pg_temp.pagar('d1', 2000);
  r := pg_temp.pedir('recepcao', 'd1', 'Corte');
  r := pg_temp.pedir('recepcao', 'd1', 'Corte', 'usar', r -> 'troca');
  PERFORM pg_temp.igual('4) pagos e falta', (r ->> 'pago')::numeric::integer || ' ' || (r ->> 'falta')::numeric::integer, '20 60');
  PERFORM pg_temp.igual('4) o pagamento não muda', (SELECT p.status || ' ' || p.amount_cents || ' ' || p.refunded_cents
    FROM public.customer_payments p WHERE p.id = pg_temp.id('pagamento de d1')), 'PAID 2000 0');
  PERFORM pg_temp.marcar('d2', 'Corte');
  PERFORM pg_temp.pagar('d2', 4000);
  PERFORM pg_temp.igual('4) pago igual ao novo', pg_temp.trocar('d2', 'Barba', 'usar'), 'ok');
  PERFORM pg_temp.marcar('d3', 'Corte');
  PERFORM pg_temp.pagar('d3', 4001);
  PERFORM pg_temp.recusa('d3', 'Barba', 'PAGO_MAIOR');
  PERFORM pg_temp.recusa('d3', 'Consulta', 'PAGO_SEM_VALOR');
  PERFORM pg_temp.igual('4) manter cobre o pago', pg_temp.trocar('d3', 'Barba', 'manter'), 'ok');
  PERFORM pg_temp.marcar('d4', 'Corte');
  PERFORM pg_temp.pagar('d4', 2000, 'PROCESSING');
  PERFORM pg_temp.recusa('d4', 'Luzes', 'PAGAMENTO_EM_ANDAMENTO');
  PERFORM pg_temp.marcar('d5', 'Corte');
  PERFORM pg_temp.pagar('d5', 2000, 'CHARGEBACK');
  PERFORM pg_temp.recusa('d5', 'Luzes', 'CONTESTACAO_ABERTA');
  PERFORM pg_temp.marcar('d6', 'Corte');
  PERFORM pg_temp.pagar('d6', 2000);
  INSERT INTO public.customer_payment_disputes
    (payment_id, shop_id, stripe_dispute_id, amount_cents, stripe_status, situacao, aberta_em, lida_em, conferir_em)
  VALUES (pg_temp.id('pagamento de d6'), pg_temp.id('loja'), 'dp_prova_servico', 2000, 'warning_needs_response', 'consulta', now(), now(), now());
  PERFORM pg_temp.recusa('d6', 'Luzes', 'CONTESTACAO_ABERTA');
  PERFORM pg_temp.marcar('d7', 'Corte');
  PERFORM pg_temp.pagar('d7', 2000);
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customer_payment_refunds (payment_id, shop_id, amount_cents, status, idempotency_key)
  VALUES (pg_temp.id('pagamento de d7'), pg_temp.id('loja'), 500, 'RESERVED', 'prova-servico-d7');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.recusa('d7', 'Luzes', 'DEVOLUCAO_ABERTA');
END $dinheiro$;

-- 5) recusas
DO $recusas$
DECLARE x record;
BEGIN
  PERFORM pg_temp.marcar('r1', 'Corte');
  PERFORM pg_temp.recusa('r1', 'Antigo', 'SERVICO_INVALIDO');
  PERFORM pg_temp.recusa('r1', 'De B', 'SERVICO_INVALIDO');
  PERFORM pg_temp.recusa('r1', 'Unha', 'PROFISSIONAL_NAO_ATENDE');
  -- o seguinte começa logo depois: 30 minutos cabem, 90 não
  INSERT INTO public.appointments (shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
  SELECT a.shop_id, a.professional_id, a.client_id, a.service_id, a.ends_at, a.ends_at + interval '30 minutes', 'confirmed', 80
    FROM public.appointments a WHERE a.id = pg_temp.id('r1');
  PERFORM pg_temp.recusa('r1', 'Luzes', 'HORARIO_OCUPADO');
  PERFORM pg_temp.igual('5) o que cabe, troca', pg_temp.trocar('r1', 'Barba', 'usar'), 'ok');

  PERFORM pg_temp.marcar('r2', 'Corte');
  PERFORM pg_temp.abrir('r2');
  UPDATE public.comanda_items SET unit_price_cents = 7000, total_cents = 7000 WHERE comanda_id = pg_temp.id('comanda de r2');
  PERFORM pg_temp.recusa('r2', 'Barba', 'COMANDA_ALTERADA');
  PERFORM pg_temp.marcar('r3', 'Corte');
  PERFORM pg_temp.abrir('r3');
  SET LOCAL session_replication_role = replica;
  UPDATE public.comandas SET status = 'closed', closed_at = now() WHERE id = pg_temp.id('comanda de r3');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.recusa('r3', 'Barba', 'COMANDA_FECHADA');

  PERFORM pg_temp.marcar('r4', 'Corte');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, para, origem)
  VALUES (pg_temp.id('r4'), pg_temp.id('loja'), 'pacote', 'confirmed', 'equipe');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.recusa('r4', 'Barba', 'SESSAO_DE_PACOTE');
  PERFORM pg_temp.marcar('r5', 'Corte');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.loyalty_redemptions (shop_id, client_id, reward_id, appointment_id)
  VALUES (pg_temp.id('loja'), pg_temp.id('caio'), gen_random_uuid(), pg_temp.id('r5'));
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.recusa('r5', 'Barba', 'PREMIO_RESGATADO');
  FOR x IN SELECT * FROM (VALUES ('r6', 'canceled'), ('r7', 'no_show')) t(nome, situacao) LOOP
    PERFORM pg_temp.marcar(x.nome, 'Corte');
    UPDATE public.appointments SET status = x.situacao::public.appointment_status WHERE id = pg_temp.id(x.nome);
    PERFORM pg_temp.recusa(x.nome, 'Barba', 'ESTADO_INVALIDO');
  END LOOP;
END $recusas$;

-- 6) papéis
DO $papeis$
DECLARE x record; v_nome text;
BEGIN
  FOR x IN SELECT * FROM (VALUES ('dona', 'ok'), ('socia', 'ok'), ('admin', 'ok'), ('gerente', 'ok'), ('recepcao', 'ok'), ('ana_conta', 'NAO_ENCONTRADO'),
      ('caio_conta', 'NAO_ENCONTRADO'), ('ex_recepcao', 'NAO_ENCONTRADO'), ('estranho', 'NAO_ENCONTRADO'), ('dona_b', 'NAO_ENCONTRADO'), ('anon', '42501')) t(quem, certo) LOOP
    v_nome := 'papel ' || x.quem;
    PERFORM pg_temp.marcar(v_nome, 'Corte');
    PERFORM pg_temp.igual('6) ' || x.quem, pg_temp.trocar(v_nome, 'Barba', 'usar', x.quem), x.certo);
    PERFORM pg_temp.igual('6) efeito de ' || x.quem, split_part(pg_temp.foto(v_nome), ' ', 1), CASE x.certo WHEN 'ok' THEN 'Barba' ELSE 'Corte' END);
  END LOOP;
END $papeis$;

-- 7) histórico e avisos
DO $historico$
DECLARE v_antes bigint; h record;
BEGIN
  PERFORM pg_temp.marcar('h1', 'Barba', 'bruna');
  PERFORM pg_temp.abrir('h1');
  v_antes := (SELECT count(*) FROM public.domain_events WHERE aggregate_id = pg_temp.id('h1'));
  PERFORM pg_temp.igual('7) troca para o coberto', pg_temp.trocar('h1', 'Corte', 'usar', 'dona'), 'ok');
  SELECT * INTO h FROM public.appointment_status_history WHERE appointment_id = pg_temp.id('h1') AND evento = 'servico';
  PERFORM pg_temp.igual('7) quem', h.feito_por::text, pg_temp.id('dona')::text);
  PERFORM pg_temp.igual('7) o quê', h.motivo, 'Barba para Corte; valor trocado de R$ 40,00 para R$ 80,00; incluído no clube');
  PERFORM pg_temp.igual('7) um aviso, com clube e comanda',
    ((SELECT count(*) FROM public.domain_events WHERE aggregate_id = pg_temp.id('h1')) - v_antes)::text, '1');
  PERFORM pg_temp.marcar('h2', 'Corte');
  v_antes := (SELECT count(*) FROM public.domain_events WHERE aggregate_id = pg_temp.id('h2'));
  PERFORM pg_temp.igual('7) sem comanda', pg_temp.trocar('h2', 'Barba', 'usar'), 'ok');
  PERFORM pg_temp.igual('7) um aviso', ((SELECT count(*) FROM public.domain_events WHERE aggregate_id = pg_temp.id('h2')) - v_antes)::text, '1');
END $historico$;

-- 8) o cliente já chegou
DO $chegou$
DECLARE n text; r jsonb;
BEGIN
  FOREACH n IN ARRAY ARRAY['e1', 'e2', 'e3'] LOOP
    PERFORM pg_temp.marcar(n, 'Corte');
    -- o registro da chegada é do dia: quem estava neste horário sai para o ano que vem
    UPDATE public.appointments a SET starts_at = a.starts_at + v.salto, ends_at = a.ends_at + v.salto
      FROM (SELECT nextval('pg_temp.vez') * interval '3 hours' + interval '400 days' AS salto) v
     WHERE a.professional_id = pg_temp.id('ana') AND a.starts_at < now() + interval '2 hours' AND a.ends_at > now() - interval '1 hour';
    UPDATE public.appointments SET starts_at = now() - interval '5 minutes', ends_at = now() + interval '25 minutes' WHERE id = pg_temp.id(n);
    IF n = 'e2' THEN PERFORM pg_temp.pagar(n, 2000); END IF;
    PERFORM pg_temp.igual('8) chegou: ' || n, pg_temp.como('recepcao', format('SELECT public.brizu_checkin_atendimento(%L)', pg_temp.id(n))) ->> 'ok', 'true');
    PERFORM pg_temp.abrir(n);
    PERFORM pg_temp.igual('8) lançado: ' || n, pg_temp.foto(n), 'Corte 80 30min | Corte 8000 = 8000 | usos 0');
    IF n = 'e3' THEN
      -- quem conclui é o servidor
      PERFORM set_config('request.jwt.claims', '', true);
      UPDATE public.appointments SET status = 'completed' WHERE id = pg_temp.id(n);
      PERFORM pg_temp.recusa(n, 'Barba', 'ESTADO_INVALIDO');
      CONTINUE;
    END IF;
    r := pg_temp.pedir('recepcao', n, 'Barba');
    r := pg_temp.pedir('recepcao', n, 'Barba', 'usar', r -> 'troca');
    PERFORM pg_temp.igual('8) trocou: ' || n, r ->> 'ok', 'true');
    PERFORM pg_temp.igual('8) cobra só o novo: ' || n, pg_temp.foto(n), 'Barba 40 30min | Barba 4000 = 4000 | usos 0');
    PERFORM pg_temp.igual('8) a chegada fica: ' || n, (SELECT (checked_in_at IS NOT NULL)::text FROM public.appointments WHERE id = pg_temp.id(n)), 'true');
  END LOOP;
  PERFORM pg_temp.igual('8) o sinal segue valendo', (SELECT p.status || ' ' || p.amount_cents || ' ' || p.refunded_cents
    FROM public.customer_payments p WHERE p.id = pg_temp.id('pagamento de e2')), 'PAID 2000 0');
END $chegou$;

-- 9)
DO $refeito$
DECLARE x record; v_uso integer;
BEGIN
  UPDATE public.shops SET comissao_em_pacote = true WHERE id = pg_temp.id('loja');
  UPDATE public.professionals SET commission_pct = 40 WHERE id = pg_temp.id('ana');
  PERFORM pg_temp.marcar('f1', 'Corte', 'bruna');
  UPDATE public.appointments a SET starts_at = a.starts_at + interval '800 days', ends_at = a.ends_at + interval '800 days'
   WHERE a.professional_id = pg_temp.id('ana') AND a.id <> pg_temp.id('f1') AND a.starts_at < now() + interval '2 hours' AND a.ends_at > now() - interval '1 hour';
  UPDATE public.appointments SET starts_at = now() - interval '5 minutes', ends_at = now() + interval '25 minutes' WHERE id = pg_temp.id('f1');
  PERFORM pg_temp.abrir('f1');
  FOR x IN SELECT * FROM (VALUES (1, 'Corte', 1), (2, 'Barba', 0), (3, 'Corte', 1), (4, 'Luzes', 0)) t(n, servico, usos) ORDER BY n LOOP
    IF x.n > 1 THEN
      PERFORM pg_temp.igual('9) desfaz ' || x.n, pg_temp.como('dona', format('SELECT public.brizu_desfazer_conclusao(%L, %L)', pg_temp.id('f1'), 'serviço errado')) ->> 'ok', 'true');
      PERFORM pg_temp.igual('9) desfeita, nada a pagar ' || x.n, (SELECT string_agg(k.status, ',') FROM public.commissions k WHERE k.appointment_id = pg_temp.id('f1')), 'canceled');
      PERFORM pg_temp.igual('9) troca para ' || x.servico, pg_temp.trocar('f1', x.servico, 'usar', 'dona'), 'ok');
    END IF;
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    PERFORM public.complete_appointment_with_consumption(pg_temp.id('f1'), pg_temp.id('dona'));
    SELECT u.base_centavos INTO v_uso FROM private.usos_do_clube u WHERE u.appointment_id = pg_temp.id('f1');
    PERFORM pg_temp.igual('9) ' || x.n || ', o clube cobre', (v_uso IS NOT NULL)::integer::text, x.usos::text);
    PERFORM pg_temp.igual('9) ' || x.n || ', uma comissão: ' || x.servico,
      (SELECT string_agg(concat_ws(' ', k.status, round(k.amount, 2), k.subscription_id IS NOT NULL), ' + ') FROM public.commissions k WHERE k.appointment_id = pg_temp.id('f1')),
      concat_ws(' ', 'pending', round(coalesce(v_uso / 100.0, (SELECT s.price FROM public.services s WHERE s.id = pg_temp.id(x.servico))) * 0.4, 2), v_uso IS NOT NULL));
  END LOOP;
END $refeito$;

-- 10) duas pessoas no mesmo atendimento, com a comanda aberta
DO $duas$
DECLARE v_antes text;
BEGIN
  PERFORM pg_temp.marcar('g1', 'Corte');
  PERFORM pg_temp.abrir('g1');
  -- a recepção troca, e a resposta se perde
  PERFORM pg_temp.igual('10) a primeira troca', pg_temp.pedir('recepcao', 'g1', 'Escova', _viu => 'Corte') ->> 'ok', 'true');
  v_antes := pg_temp.foto('g1') || (SELECT count(*) FROM public.domain_events) || '/' || (SELECT count(*) FROM public.appointment_status_history);
  PERFORM pg_temp.igual('10) repetir diz que está feito', pg_temp.pedir('recepcao', 'g1', 'Escova', _viu => 'Corte') ->> 'idempotente', 'true');
  PERFORM pg_temp.igual('10) repetir não grava nem avisa',
    pg_temp.foto('g1') || (SELECT count(*) FROM public.domain_events) || '/' || (SELECT count(*) FROM public.appointment_status_history), v_antes);
  -- a dona troca no meio: o pedido antigo da recepção não desfaz
  PERFORM pg_temp.igual('10) a dona troca', pg_temp.trocar('g1', 'Barba', 'usar', 'dona'), 'ok');
  v_antes := pg_temp.foto('g1') || (SELECT count(*) FROM public.domain_events) || '/' || (SELECT count(*) FROM public.appointment_status_history);
  PERFORM pg_temp.igual('10) o pedido antigo recusa', pg_temp.pedir('recepcao', 'g1', 'Escova', _viu => 'Corte') ->> 'code', 'OUTRA_PESSOA_MUDOU');
  PERFORM pg_temp.igual('10) fica a troca da dona',
    pg_temp.foto('g1') || (SELECT count(*) FROM public.domain_events) || '/' || (SELECT count(*) FROM public.appointment_status_history), v_antes);
  -- depois de conferir como ficou, a troca vale
  PERFORM pg_temp.igual('10) depois de conferir', pg_temp.trocar('g1', 'Escova', 'usar'), 'ok');
END $duas$;

SELECT 'ok: trocar só o serviço' AS resultado;
ROLLBACK;
