-- Clube de assinatura do cliente (migração 20261124003486), no banco EM VIGOR, pelas rotinas de verdade.
--   1) incluir paga o primeiro período: uma receita. ATAQUES: o mesmo pedido de novo, outro pedido, o pedido com outros dados
--      e dinheiro com o caixa fechado não recebem outra vez nem deixam assinatura pela metade;
--   2) visita de vários serviços: cada atendimento gasta o benefício do serviço dele, uma vez; o que não está no plano e o
--      que passou da quantidade são cobrados;
--   3) comissão: o valor do período na proporção dos preços, guardados no recebimento, com a sobra no primeiro uso. Mudar o
--      catálogo depois não muda. Serviço sem preço vale a média; todos sem preço, partes iguais. A soma dá o valor pago;
--   4) desfazer devolve o uso, o preço e a comissão pendente; concluir de novo não gasta duas vezes;
--   5) comanda: o coberto não vira item, e concluir depois não gasta de novo; o já cobrado numa comanda não gasta.
--      ATAQUE: trocar o serviço depois de abrir a comanda não leva de graça o que não está no plano;
--      A equipe lê qual serviço da comanda o clube cobriu: dona, sócia, administração, gerência e recepção. ATAQUE: profissional,
--      cliente, estranho, outra dona e anon são recusados, e a outra dona não lê pela loja dela;
--   6) atraso: 7 dias valem, depois pausa; o marcado antes da pausa mantém; com 30 dias acaba;
--   7) "recebi": cedo demais, período já recebido e clube que não renova são recusados; um período por vez;
--   8) plano do estabelecimento vencido: não recebe, mas o período pago vale e encerrar continua. Suspenso, não encerra;
--   9) encerrar na hora: devolve uma vez, nunca acima do pago, e o benefício para;
--  10) ATAQUES por papel: dona, sócia, administração, gerência, recepção, profissional, cliente, estranho, outra dona e anon;
--      a recepção vende pelo preço cadastrado e recebe, mas não cria nem muda plano, preço, benefício ou comissão, não dá
--      desconto, não encerra e não devolve;
--  11) a API não toca nas tabelas nem ocupa o lugar da receita, e plano com benefício inválido é recusado;
--  12) o cliente vê só o próprio clube.
-- Roda numa transação e DESFAZ tudo, como supabase_admin (a prova por papel precisa de authenticator).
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
CREATE FUNCTION pg_temp.hoje() RETURNS date LANGUAGE sql STABLE AS
  $f$ SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo;
  END IF;
END $f$;
CREATE FUNCTION pg_temp.sou(_nome text) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.jwt.claims',
    CASE _nome WHEN 'servidor' THEN '{"role":"service_role"}' WHEN 'anon' THEN '{"role":"anon"}'
    ELSE jsonb_build_object('role', 'authenticated', 'sub', (SELECT i.id FROM ids i WHERE i.nome = _nome))::text END, true)
$f$;
-- o código da resposta ('ok' quando deu certo) ou o da recusa; na de permissão, a mensagem, que diz qual trava recusou
CREATE FUNCTION pg_temp.tenta(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  EXECUTE _sql INTO r;
  RETURN CASE WHEN (r ->> 'ok')::boolean THEN 'ok' || CASE WHEN (r ->> 'repetido')::boolean THEN ' repetido' ELSE '' END
              ELSE coalesce(r ->> 'code', 'leu') END;
EXCEPTION
  WHEN insufficient_privilege THEN RETURN SQLERRM;
  WHEN OTHERS THEN RETURN SQLSTATE;
END $f$;
-- quantas linhas gravaria (ou o que _confere lê depois de gravar), ou por que foi recusado; nada fica
CREATE FUNCTION pg_temp.gravaria(_sql text, _confere text DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE q text;
BEGIN
  EXECUTE _sql;
  GET DIAGNOSTICS q = ROW_COUNT;
  IF _confere IS NOT NULL THEN EXECUTE _confere INTO q; END IF;
  RAISE EXCEPTION '%', q USING ERRCODE = 'P0099';
EXCEPTION
  WHEN SQLSTATE 'P0099' THEN RETURN SQLERRM;
  WHEN insufficient_privilege THEN RETURN SQLERRM;
END $f$;
CREATE FUNCTION pg_temp.incluir(_cliente text, _plano text, _forma text, _pedido text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(format('SELECT public.brizu_incluir_no_clube(%L, %L, %L, %L, %L)',
    pg_temp.id('loja'), pg_temp.id(_cliente), pg_temp.id(_plano), _forma, pg_temp.id(_pedido)))
$f$;
CREATE FUNCTION pg_temp.receber(_clube text, _pago_ate date, _pedido text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(format('SELECT public.brizu_receber_clube(%L, %L, %L, %L)',
    pg_temp.id(_clube), 'pix', _pago_ate, pg_temp.id(_pedido)))
$f$;
CREATE FUNCTION pg_temp.encerrar(_clube text, _agora boolean, _devolver integer, _pedido text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(format('SELECT public.brizu_encerrar_clube(%L, %L, %L, %L, %L, %L)',
    pg_temp.id(_clube), _agora, _devolver, 'pix', 'pediu para sair', pg_temp.id(_pedido)))
$f$;
CREATE FUNCTION pg_temp.ler(_clube text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT a FROM jsonb_array_elements(public.brizu_clubes_do_estabelecimento(pg_temp.id('loja')) -> 'assinantes') a
   WHERE a ->> 'id' = pg_temp.id(_clube)::text
$f$;
-- "Barba 0/1, Corte 1/2"
CREATE FUNCTION pg_temp.saldo(_lido jsonb) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(format('%s %s/%s', s ->> 'servico', s ->> 'usados', s ->> 'quantidade'), ', ' ORDER BY s ->> 'servico')
    FROM jsonb_array_elements(_lido -> 'saldo') s
$f$;
-- as que gravam como o banco por dentro: só o dono da prova chama
CREATE FUNCTION pg_temp.marcar(_nome text, _servico text, _dia date, _marcado timestamptz DEFAULT now(), _cliente text DEFAULT 'bruna')
RETURNS void LANGUAGE plpgsql AS $f$
-- um horário por marcação: a agenda não aceita dois da mesma profissional ao mesmo tempo, nem com os gatilhos desligados
DECLARE v uuid; v_inicio timestamptz := (_dia + time '08:00'
  + (SELECT count(*) FROM public.appointments a WHERE a.shop_id = pg_temp.id('loja')) * interval '30 minutes') AT TIME ZONE 'America/Sao_Paulo';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments
    (shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price, created_at)
  VALUES (pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id(_cliente), pg_temp.id(_servico), v_inicio,
          v_inicio + interval '30 minutes', 'confirmed', 80, _marcado) RETURNING id INTO v;
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES (_nome, v);
END $f$;
CREATE FUNCTION pg_temp.concluir(_nome text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.sou('servidor');
  PERFORM public.complete_appointment_with_consumption(pg_temp.id(_nome), pg_temp.id('dona'));
  RETURN (SELECT a.status || ' ' || trim_scale(a.price) FROM public.appointments a WHERE a.id = pg_temp.id(_nome));
END $f$;
CREATE FUNCTION pg_temp.mudar(_nome text, _status text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.sou('servidor');
  UPDATE public.appointments SET status = _status::public.appointment_status WHERE id = pg_temp.id(_nome);
  RETURN (SELECT a.status || ' ' || trim_scale(a.price) FROM public.appointments a WHERE a.id = pg_temp.id(_nome));
END $f$;
-- o relógio não anda na prova: anda o único período pago, para vencer _dias depois de hoje
CREATE FUNCTION pg_temp.vence_em(_clube text, _dias integer) RETURNS void LANGUAGE sql AS $f$
  UPDATE private.periodos_do_clube SET inicio = pg_temp.hoje() + _dias - 30, fim = pg_temp.hoje() + _dias
   WHERE subscription_id = pg_temp.id(_clube);
  UPDATE public.subscriptions SET ancora = pg_temp.hoje() + _dias - 30 WHERE id = pg_temp.id(_clube);
$f$;
CREATE FUNCTION pg_temp.receitas() RETURNS text LANGUAGE sql AS $f$
  SELECT count(*) || ' ' || coalesce(sum(f.amount_cents), 0) FROM public.finance_entries f
   WHERE f.shop_id = pg_temp.id('loja') AND f.kind = 'income'
$f$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;

DO $monta$
DECLARE n text; v uuid; v_loja uuid;
BEGIN
  FOREACH n IN ARRAY ARRAY['dona','socia','admin','gerente','recepcao','ana_conta','bruna_conta','caio_conta','estranho','dona_b',
                           'p1','p2','p3','p4','p5','p6','p7','p8','p9','p10','p11','p12'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
  END LOOP;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT i.id, 'prova-clube-' || i.id || '@teste.invalid' FROM ids i WHERE i.nome !~ '^p[0-9]';
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Clube B', 'prova-clube-b-' || replace(pg_temp.id('dona_b')::text, '-', ''),
          'active', now() + interval '10 days', 'America/Sao_Paulo') RETURNING id INTO v;
  INSERT INTO ids VALUES ('loja_b', v);
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v, 'De B', 80, 30) RETURNING id INTO v;
  INSERT INTO ids VALUES ('servico_b', v);
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone, comissao_em_pacote)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Clube A', 'prova-clube-a-' || replace(pg_temp.id('dona')::text, '-', ''),
          'active', now() + interval '10 days', 'America/Sao_Paulo', true) RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
    (v_loja, pg_temp.id('ana_conta'), 'professional')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, active, user_id, commission_pct)
  VALUES (v_loja, 'Ana', true, pg_temp.id('ana_conta'), 40) RETURNING id INTO v;
  INSERT INTO ids VALUES ('ana', v);
  FOREACH n IN ARRAY ARRAY['Corte', 'Barba', 'Hidratação'] LOOP
    INSERT INTO public.services (shop_id, name, price, duration_minutes, active) VALUES (v_loja, n, CASE n WHEN 'Barba' THEN 30 ELSE 50 END, 30, true) RETURNING id INTO v;
    INSERT INTO ids VALUES (n, v);
    INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, pg_temp.id('ana'), v);
  END LOOP;
  FOREACH n IN ARRAY ARRAY['bruna', 'caio'] LOOP
    INSERT INTO public.clients (shop_id, name, phone, user_id, auth_user_id)
    VALUES (v_loja, initcap(n), CASE n WHEN 'bruna' THEN '11955550001' ELSE '11955550002' END,
            pg_temp.id(n || '_conta'), pg_temp.id(n || '_conta')) RETURNING id INTO v;
    INSERT INTO ids VALUES (n, v);
  END LOOP;
  SET LOCAL session_replication_role = origin;
END $monta$;

-- 11) o plano, pela API, como a tela grava
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT pg_temp.sou('gerente');
INSERT INTO public.subscription_plans (shop_id, name, price_cents, billing_cycle, active)
VALUES (pg_temp.id('loja'), 'Clube prova', 9001, 'monthly', true), (pg_temp.id('loja'), 'Clube vazio', 5000, 'monthly', true);
RESET ROLE;
RESET SESSION AUTHORIZATION;
INSERT INTO ids SELECT CASE p.name WHEN 'Clube prova' THEN 'plano' ELSE 'vazio' END, p.id
  FROM public.subscription_plans p WHERE p.shop_id = pg_temp.id('loja');

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
DO $plano$
DECLARE x record;
BEGIN
  PERFORM pg_temp.sou('gerente');
  FOR x IN SELECT * FROM (VALUES
      ('serviço de outro estabelecimento', jsonb_build_array(jsonb_build_object('service_id', pg_temp.id('servico_b'), 'quantidade', 1))),
      ('quantidade zero', jsonb_build_array(jsonb_build_object('service_id', pg_temp.id('Corte'), 'quantidade', 0))),
      ('quantidade 100', jsonb_build_array(jsonb_build_object('service_id', pg_temp.id('Corte'), 'quantidade', 100))),
      ('quantidade quebrada', jsonb_build_array(jsonb_build_object('service_id', pg_temp.id('Corte'), 'quantidade', 1.5))),
      ('sem quantidade', jsonb_build_array(jsonb_build_object('service_id', pg_temp.id('Corte')))),
      ('repetido', jsonb_build_array(jsonb_build_object('service_id', pg_temp.id('Corte'), 'quantidade', 1),
                                     jsonb_build_object('service_id', pg_temp.id('Corte'), 'quantidade', 2)))) v(nome, lista)
  LOOP
    BEGIN
      UPDATE public.subscription_plans SET benefits = x.lista WHERE id = pg_temp.id('plano');
      RAISE EXCEPTION 'FALHOU: 11) gravou o plano com %', x.nome USING ERRCODE = 'P0002';
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
  END LOOP;
  UPDATE public.subscription_plans SET benefits = jsonb_build_array(
    jsonb_build_object('service_id', pg_temp.id('Corte'), 'quantidade', 2, 'servico', 'nome trocado'),
    jsonb_build_object('service_id', pg_temp.id('Barba'), 'quantidade', 1)) WHERE id = pg_temp.id('plano');
  PERFORM pg_temp.igual('11) o nome é o do serviço', (SELECT string_agg(b ->> 'servico', ', ')
    FROM public.subscription_plans p, jsonb_array_elements(p.benefits) b WHERE p.id = pg_temp.id('plano')), 'Barba, Corte');
END $plano$;

-- 10) criar e mudar o plano é da gestão, e ninguém apaga; a comissão é de dona e sócia (sessão) e também da administração
-- (percentual). ATAQUE: a recepção, que vende pelo preço cadastrado, não toca em nada disso pela API
DO $gestao$
DECLARE n text; x record;
BEGIN
  FOREACH n IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'ana_conta', 'bruna_conta', 'estranho', 'dona_b'] LOOP
    PERFORM pg_temp.sou(n);
    PERFORM pg_temp.igual('10) ' || n || ' cria plano', pg_temp.gravaria(format(
      'INSERT INTO public.subscription_plans (shop_id, name, price_cents, billing_cycle, active) VALUES (%L, %L, 1, %L, true)',
      pg_temp.id('loja'), 'Clube de ' || n, 'monthly')), CASE WHEN n IN ('dona', 'socia', 'admin', 'gerente') THEN '1'
      ELSE 'new row violates row-level security policy for table "subscription_plans"' END);
    FOR x IN SELECT * FROM (VALUES ('preço', 'price_cents = 1'), ('ciclo', 'billing_cycle = ''yearly'''), ('situação', 'active = false'),
        ('benefícios', format('benefits = %L', jsonb_build_array(jsonb_build_object('service_id', pg_temp.id('Corte'), 'quantidade', 99)))))
        v(nome, troca) LOOP
      PERFORM pg_temp.igual(format('10) %s muda %s', n, x.nome),
        pg_temp.gravaria(format('UPDATE public.subscription_plans SET %s WHERE id = %L', x.troca, pg_temp.id('plano'))),
        CASE WHEN n IN ('dona', 'socia', 'admin', 'gerente') THEN '1' ELSE '0' END);
    END LOOP;
    PERFORM pg_temp.igual('10) ' || n || ' apaga', pg_temp.gravaria(format(
      'DELETE FROM public.subscription_plans WHERE id = %L', pg_temp.id('plano'))), 'permission denied for table subscription_plans');
    PERFORM pg_temp.igual('10) ' || n || ' desliga a comissão', pg_temp.gravaria(format(
      'SELECT public.brizu_definir_comissao_em_pacote(%L, false)', pg_temp.id('loja')),
      format('SELECT s.comissao_em_pacote::text FROM public.shops s WHERE s.id = %L', pg_temp.id('loja'))),
      CASE WHEN n IN ('dona', 'socia') THEN 'false' ELSE 'comissoes: restrito à dona da loja' END);
    PERFORM pg_temp.igual('10) ' || n || ' muda o percentual', pg_temp.gravaria(format(
      'UPDATE public.professionals SET commission_pct = 100 WHERE id = %L', pg_temp.id('ana'))),
      CASE WHEN n IN ('dona', 'socia', 'admin') THEN '1' ELSE '0' END);
  END LOOP;
END $gestao$;

-- 10) quem não é da equipe de atendimento não inclui nem lê
DO $fora$
DECLARE n text;
BEGIN
  FOREACH n IN ARRAY ARRAY['ana_conta', 'bruna_conta', 'estranho', 'dona_b'] LOOP
    PERFORM pg_temp.sou(n);
    PERFORM pg_temp.igual('10) ' || n || ' inclui', pg_temp.incluir('bruna', 'plano', 'pix', 'p1'), 'forbidden');
    PERFORM pg_temp.igual('10) ' || n || ' lê', pg_temp.tenta(format('SELECT public.brizu_clubes_do_estabelecimento(%L)', pg_temp.id('loja'))), 'forbidden');
  END LOOP;
  -- 1)
  PERFORM pg_temp.sou('recepcao');
  PERFORM pg_temp.igual('1) caixa fechado', pg_temp.incluir('bruna', 'plano', 'cash', 'p1'), 'CAIXA_FECHADO');
  PERFORM pg_temp.igual('1) e nada ficou', jsonb_array_length(public.brizu_clubes_do_estabelecimento(pg_temp.id('loja')) -> 'assinantes')::text, '0');
  PERFORM pg_temp.igual('1) plano sem benefício', pg_temp.incluir('bruna', 'vazio', 'pix', 'p1'), 'PLANO_SEM_BENEFICIO');
  PERFORM pg_temp.igual('1) a recepção inclui', pg_temp.incluir('bruna', 'plano', 'pix', 'p1'), 'ok');
  PERFORM pg_temp.igual('1) o mesmo pedido', pg_temp.incluir('bruna', 'plano', 'pix', 'p1'), 'ok repetido');
  PERFORM pg_temp.igual('1) o pedido com outra forma', pg_temp.incluir('bruna', 'plano', 'debit', 'p1'), 'PEDIDO_DE_OUTRA_VENDA');
  PERFORM pg_temp.igual('1) o pedido para outro cliente', pg_temp.incluir('caio', 'plano', 'pix', 'p1'), 'PEDIDO_DE_OUTRA_VENDA');
  PERFORM pg_temp.igual('1) outro pedido', pg_temp.incluir('bruna', 'plano', 'pix', 'p2'), 'JA_PARTICIPA');
END $fora$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
INSERT INTO ids SELECT 'clube', p.subscription_id FROM private.periodos_do_clube p WHERE p.id = pg_temp.id('p1');
SELECT pg_temp.igual('1) uma receita', pg_temp.receitas(), '1 9001');

-- 2), 3), 4) e 5)
DO $uso$
DECLARE r jsonb; v_hoje date := pg_temp.hoje(); v_comanda uuid;
BEGIN
  PERFORM pg_temp.marcar(x.nome, x.servico, v_hoje) FROM (VALUES
    ('corte1', 'Corte'), ('barba1', 'Barba'), ('hidra1', 'Hidratação'), ('corte2', 'Corte'), ('corte3', 'Corte')) x(nome, servico);
  PERFORM pg_temp.igual('2) corte', pg_temp.concluir('corte1'), 'completed 0');
  PERFORM pg_temp.igual('2) barba', pg_temp.concluir('barba1'), 'completed 0');
  -- 3) o preço de agora já não vale para o período pago
  UPDATE public.services SET price = 500 WHERE id = pg_temp.id('Barba');
  PERFORM pg_temp.igual('2) fora do plano', pg_temp.concluir('hidra1'), 'completed 80');
  PERFORM pg_temp.sou('recepcao');
  PERFORM pg_temp.igual('2) saldo', pg_temp.saldo(pg_temp.ler('clube')), 'Barba 1/1, Corte 1/2');

  -- 5) a comanda conta o uso antes da conclusão
  SELECT c.comanda_id INTO v_comanda FROM public.brizu_abrir_comanda_do_atendimento(pg_temp.id('loja'), pg_temp.id('corte2')) c;
  PERFORM pg_temp.igual('5) sem item', (SELECT count(*)::text FROM public.comanda_items WHERE comanda_id = v_comanda), '0');
  PERFORM pg_temp.igual('5) saldo na comanda', pg_temp.saldo(pg_temp.ler('clube')), 'Barba 1/1, Corte 2/2');
  PERFORM pg_temp.igual('5) conclui', pg_temp.concluir('corte2'), 'completed 0');
  PERFORM pg_temp.sou('recepcao');
  PERFORM pg_temp.igual('5) não gastou de novo', pg_temp.saldo(pg_temp.ler('clube')), 'Barba 1/1, Corte 2/2');
  PERFORM pg_temp.igual('2) acima da quantidade', pg_temp.concluir('corte3'), 'completed 80');

  -- 3) 9001 em dois cortes de 50 e uma barba de 30: 3461, 3461 e 2077, com a sobra de 2 no primeiro uso; 40% de cada
  PERFORM pg_temp.igual('3) comissões', (SELECT string_agg(c.base_centavos || ' ' || trim_scale(c.amount), ', ' ORDER BY c.base_centavos)
    FROM public.commissions c WHERE c.subscription_id = pg_temp.id('clube') AND c.status = 'pending'), '2077 8.31, 3461 13.84, 3463 13.85');
  PERFORM pg_temp.sou('ana_conta');
  r := public.brizu_comissoes_lista(pg_temp.id('loja'), NULL, 'pending', NULL, NULL, 100);
  PERFORM pg_temp.igual('3) origem', (SELECT (i -> 'clube')::text FROM jsonb_array_elements(r -> 'itens') i
    WHERE i ->> 'atendimento' = pg_temp.id('corte1')::text), '{"nome": "Clube prova", "percentual": 40, "base_centavos": 3463}');
  PERFORM pg_temp.sou('dona');
  PERFORM pg_temp.igual('3) nas metas', (SELECT p #>> '{realizado,sessoes_centavos}'
    FROM jsonb_array_elements(public.brizu_metas_da_equipe(pg_temp.id('loja'), date_trunc('month', v_hoje)::date) -> 'profissionais') p
   WHERE p ->> 'id' = pg_temp.id('ana')::text), '9001');
  PERFORM pg_temp.igual('3) nenhuma receita do atendimento coberto', (SELECT count(*)::text FROM public.finance_entries
    WHERE appointment_id IN (pg_temp.id('corte1'), pg_temp.id('corte2'), pg_temp.id('barba1'))), '0');

  -- 4)
  PERFORM pg_temp.igual('4) desfaz', pg_temp.mudar('barba1', 'confirmed'), 'confirmed 80');
  PERFORM pg_temp.igual('4) comissão', (SELECT status FROM public.commissions WHERE appointment_id = pg_temp.id('barba1')), 'canceled');
  PERFORM pg_temp.sou('recepcao');
  PERFORM pg_temp.igual('4) o uso voltou', pg_temp.saldo(pg_temp.ler('clube')), 'Barba 0/1, Corte 2/2');
  PERFORM pg_temp.igual('4) conclui de novo', pg_temp.mudar('barba1', 'completed'), 'completed 0');
  PERFORM pg_temp.igual('4) uma comissão', (SELECT string_agg(status, ', ') FROM public.commissions WHERE appointment_id = pg_temp.id('barba1')), 'pending');
END $uso$;

-- 5) o que já está cobrado numa comanda não gasta o benefício
SAVEPOINT cobrado;
DELETE FROM private.usos_do_clube;
DO $cobrado$
DECLARE v_comanda uuid;
BEGIN
  PERFORM pg_temp.marcar('cobrado', 'Corte', pg_temp.hoje(), now(), 'caio');
  PERFORM pg_temp.sou('recepcao');
  SELECT c.comanda_id INTO v_comanda FROM public.brizu_abrir_comanda_do_atendimento(pg_temp.id('loja'), pg_temp.id('cobrado')) c;
  PERFORM pg_temp.igual('5) item cobrado', (SELECT count(*)::text FROM public.comanda_items WHERE comanda_id = v_comanda), '1');
  PERFORM pg_temp.igual('5) entra no clube depois', pg_temp.incluir('caio', 'plano', 'pix', 'p3'), 'ok');
  PERFORM pg_temp.igual('5) segue cobrado', pg_temp.concluir('cobrado'), 'completed 80');
  PERFORM pg_temp.igual('5) nenhum uso', (SELECT count(*)::text FROM private.usos_do_clube), '0');
END $cobrado$;
ROLLBACK TO SAVEPOINT cobrado;

-- 5) trocar o serviço com a comanda aberta devolve o uso e o preço
SAVEPOINT troca;
DELETE FROM private.usos_do_clube;
CREATE FUNCTION pg_temp.coberto(_quem text, _loja text, _nome text) RETURNS text LANGUAGE plpgsql AS $f$
-- nome sem comanda: um id que não existe
DECLARE v_comanda uuid := coalesce((SELECT c.id FROM public.comandas c WHERE c.appointment_id = pg_temp.id(_nome)), gen_random_uuid()); v uuid;
BEGIN
  PERFORM pg_temp.sou(_quem);
  EXECUTE format('SET LOCAL ROLE %I', CASE _quem WHEN 'anon' THEN 'anon' ELSE 'authenticated' END);
  BEGIN
    v := public.brizu_servico_do_clube_na_comanda(pg_temp.id(_loja), v_comanda);
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    RETURN SQLERRM;
  END;
  RESET ROLE;
  RETURN coalesce((SELECT s.name FROM public.services s WHERE s.id = v), 'nenhum');
END $f$;
DO $troca$
BEGIN
  PERFORM pg_temp.marcar('troca', 'Corte', pg_temp.hoje());
  PERFORM pg_temp.sou('recepcao');
  PERFORM public.brizu_abrir_comanda_do_atendimento(pg_temp.id('loja'), pg_temp.id('troca'));
  PERFORM pg_temp.igual('5) contado na comanda', (SELECT count(*)::text FROM private.usos_do_clube), '1');
  PERFORM pg_temp.igual('5) ' || x.nome || ' lê o coberto', pg_temp.coberto(x.nome, 'loja', 'troca'), x.certo)
    FROM (VALUES ('dona', 'Corte'), ('socia', 'Corte'), ('admin', 'Corte'), ('gerente', 'Corte'), ('recepcao', 'Corte'),
                 ('ana_conta', 'forbidden'), ('bruna_conta', 'forbidden'), ('estranho', 'forbidden'), ('dona_b', 'forbidden'),
                 ('anon', 'permission denied for function brizu_servico_do_clube_na_comanda')) x(nome, certo);
  -- ATAQUE: a comanda é de outro estabelecimento. A resposta é a mesma de uma comanda que não existe
  PERFORM pg_temp.igual('5) pela loja da outra dona', pg_temp.coberto('dona_b', 'loja_b', 'troca'), 'nenhum');
  PERFORM pg_temp.igual('5) comanda que não existe', pg_temp.coberto('dona_b', 'loja_b', 'sem comanda'), 'nenhum');
  PERFORM pg_temp.sou('servidor');
  UPDATE public.appointments SET service_id = pg_temp.id('Hidratação') WHERE id = pg_temp.id('troca');
  PERFORM pg_temp.igual('5) o uso voltou', (SELECT count(*)::text FROM private.usos_do_clube), '0');
  PERFORM pg_temp.igual('5) nada coberto', pg_temp.coberto('recepcao', 'loja', 'troca'), 'nenhum');
  PERFORM pg_temp.sou('servidor');
  PERFORM pg_temp.igual('5) e entrou na comanda aberta', (SELECT string_agg(i.name || ' ' || i.total_cents, ', ')
    FROM public.comandas c JOIN public.comanda_items i ON i.comanda_id = c.id WHERE c.appointment_id = pg_temp.id('troca')), 'Hidratação 8000');
  -- LIMITE CONHECIDO: na segunda troca o item da comanda não acompanha, com ou sem clube. Quem fizer "trocar só o serviço"
  -- acerta o item e chama private.brizu_clube_na_comanda depois de cada troca; então este caso muda
  BEGIN
    UPDATE public.appointments SET service_id = pg_temp.id('Corte') WHERE id = pg_temp.id('troca');
    PERFORM pg_temp.igual('5) segunda troca, item de hoje', (SELECT string_agg(i.name || ' ' || i.total_cents, ', ')
      FROM public.comandas c JOIN public.comanda_items i ON i.comanda_id = c.id WHERE c.appointment_id = pg_temp.id('troca')), 'Hidratação 8000');
    PERFORM pg_temp.igual('5) segunda troca, sem uso', (SELECT count(*)::text FROM private.usos_do_clube), '0');
    PERFORM pg_temp.igual('5) segunda troca, cobrado', pg_temp.concluir('troca'), 'completed 80');
    RAISE EXCEPTION 'desfaz' USING ERRCODE = 'P0099';
  EXCEPTION WHEN SQLSTATE 'P0099' THEN NULL;
  END;
  PERFORM pg_temp.igual('5) o trocado é cobrado', pg_temp.concluir('troca'), 'completed 80');

  -- o contrário: sem comanda, o serviço incluído passa a ser coberto
  PERFORM pg_temp.marcar('volta', 'Hidratação', pg_temp.hoje());
  UPDATE public.appointments SET service_id = pg_temp.id('Corte') WHERE id = pg_temp.id('volta');
  PERFORM pg_temp.igual('5) o incluído é coberto', pg_temp.concluir('volta'), 'completed 0');
  -- com o serviço antigo já cobrado na comanda, segue cobrado e não gasta o benefício
  PERFORM pg_temp.marcar('volta2', 'Hidratação', pg_temp.hoje());
  PERFORM pg_temp.sou('recepcao');
  PERFORM public.brizu_abrir_comanda_do_atendimento(pg_temp.id('loja'), pg_temp.id('volta2'));
  PERFORM pg_temp.sou('servidor');
  UPDATE public.appointments SET service_id = pg_temp.id('Corte') WHERE id = pg_temp.id('volta2');
  PERFORM pg_temp.igual('5) o já cobrado segue cobrado', pg_temp.concluir('volta2'), 'completed 80');
  PERFORM pg_temp.igual('5) um uso só', (SELECT count(*)::text FROM private.usos_do_clube), '1');
END $troca$;
ROLLBACK TO SAVEPOINT troca;

-- 5) acompanhante na mesma comanda: outro serviço incluído pela equipe é cobrado e não tira a cobertura de quem é do clube
SAVEPOINT acompanhante;
DELETE FROM private.usos_do_clube;
CREATE FUNCTION pg_temp.com_acompanhante(_nome text, _dele text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_comanda uuid; v_fim text;
BEGIN
  PERFORM pg_temp.marcar(_nome, 'Barba', pg_temp.hoje());
  PERFORM pg_temp.sou('recepcao');
  SELECT c.comanda_id INTO v_comanda FROM public.brizu_abrir_comanda_do_atendimento(pg_temp.id('loja'), pg_temp.id(_nome)) c;
  SET LOCAL ROLE authenticated;
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
  VALUES (v_comanda, pg_temp.id('loja'), 'service', pg_temp.id(_dele), _dele, 3000, 1, 3000);
  RESET ROLE;
  PERFORM pg_temp.igual('5) incluído pela equipe', (SELECT i.incluido_por::text FROM public.comanda_items i WHERE i.comanda_id = v_comanda), pg_temp.id('recepcao')::text);
  -- o cliente troca a barba pelo corte com a comanda aberta: o clube confere de novo
  PERFORM pg_temp.sou('servidor');
  UPDATE public.appointments SET service_id = pg_temp.id('Corte') WHERE id = pg_temp.id(_nome);
  v_fim := pg_temp.concluir(_nome);
  RETURN (SELECT string_agg(i.name || ' ' || i.total_cents, ', ' ORDER BY i.total_cents) FROM public.comanda_items i WHERE i.comanda_id = v_comanda)
         || ' | uso ' || coalesce((SELECT string_agg(sv.name, ', ') FROM private.usos_do_clube u JOIN public.services sv ON sv.id = u.service_id
                                    WHERE u.appointment_id = pg_temp.id(_nome)), 'nenhum')
         || ' | ' || v_fim;
END $f$;
SELECT pg_temp.igual('5) só a barba do acompanhante é cobrada', pg_temp.com_acompanhante('junto', 'Barba'), 'Barba 3000 | uso Corte | completed 0');
-- LIMITE: com o mesmo serviço não dá para saber de quem é, e o corte segue cobrado, sem gastar o uso
SELECT pg_temp.igual('5) acompanhante com o mesmo serviço', pg_temp.com_acompanhante('mesmo', 'Corte'), 'Corte 3000, Corte 8000 | uso nenhum | completed 80');
ROLLBACK TO SAVEPOINT acompanhante;

-- 3) serviço sem preço
SAVEPOINT sem_preco;
CREATE FUNCTION pg_temp.valores(_periodo integer) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM private.brizu_valorar_periodo_do_clube(s, _periodo) FROM public.subscriptions s WHERE s.id = pg_temp.id('clube');
  RETURN (SELECT string_agg(sv.name || ' ' || v.valor_centavos, ', ' ORDER BY sv.name)
            FROM private.valores_do_uso_do_clube v JOIN public.services sv ON sv.id = v.service_id
           WHERE v.subscription_id = pg_temp.id('clube') AND v.periodo = _periodo);
END $f$;
UPDATE public.services SET price = CASE name WHEN 'Barba' THEN 30 ELSE 0 END WHERE shop_id = pg_temp.id('loja');
SELECT pg_temp.igual('3) um sem preço vale a média', pg_temp.valores(98), 'Barba 3000, Corte 3000');
UPDATE public.services SET price = 0 WHERE shop_id = pg_temp.id('loja');
SELECT pg_temp.igual('3) todos sem preço', pg_temp.valores(99), 'Barba 3000, Corte 3000');
ROLLBACK TO SAVEPOINT sem_preco;

-- 6) atraso
SAVEPOINT atraso;
DELETE FROM private.usos_do_clube;
DO $atraso$
DECLARE v_hoje date := pg_temp.hoje();
BEGIN
  PERFORM pg_temp.vence_em('clube', -6);
  PERFORM pg_temp.sou('recepcao');
  PERFORM pg_temp.igual('6) 6 dias', pg_temp.ler('clube') ->> 'situacao', 'atrasado');
  PERFORM pg_temp.marcar('t6', 'Corte', v_hoje);
  PERFORM pg_temp.igual('6) 6 dias vale', pg_temp.concluir('t6'), 'completed 0');
  PERFORM pg_temp.vence_em('clube', -7);
  PERFORM pg_temp.sou('recepcao');
  PERFORM pg_temp.igual('6) 7 dias', pg_temp.ler('clube') ->> 'situacao', 'pausado');
  PERFORM pg_temp.marcar('t7', 'Corte', v_hoje);
  PERFORM pg_temp.igual('6) 7 dias não vale', pg_temp.concluir('t7'), 'completed 80');
  PERFORM pg_temp.marcar('t7antes', 'Corte', v_hoje, now() - interval '3 days');
  PERFORM pg_temp.igual('6) marcado antes da pausa', pg_temp.concluir('t7antes'), 'completed 0');
  PERFORM pg_temp.vence_em('clube', -30);
  PERFORM pg_temp.sou('recepcao');
  PERFORM pg_temp.igual('6) 30 dias', pg_temp.ler('clube') ->> 'situacao', 'encerrado');
  PERFORM pg_temp.marcar('t30', 'Barba', v_hoje, now() - interval '40 days');
  PERFORM pg_temp.igual('6) 30 dias não vale', pg_temp.concluir('t30'), 'completed 80');
  PERFORM pg_temp.sou('recepcao');
  PERFORM pg_temp.igual('6) não recebe', pg_temp.receber('clube', v_hoje - 30, 'p4'), 'ENCERRADO');
  PERFORM pg_temp.igual('6) entra de novo', pg_temp.incluir('bruna', 'plano', 'pix', 'p4'), 'ok');
END $atraso$;
ROLLBACK TO SAVEPOINT atraso;

-- 3) uso antes do pagamento guarda os preços: receber depois, com o catálogo mudado, não recalcula, e a soma bate
SAVEPOINT congelado;
DELETE FROM private.usos_do_clube;
UPDATE public.services SET price = CASE name WHEN 'Barba' THEN 30 ELSE 50 END WHERE shop_id = pg_temp.id('loja');
DO $congelado$
DECLARE v_antes text; v_hoje date := pg_temp.hoje();
BEGIN
  PERFORM pg_temp.vence_em('clube', -3);
  PERFORM pg_temp.marcar(x.nome, x.servico, v_hoje)
    FROM (VALUES ('g1', 'Corte'), ('g2', 'Corte'), ('g3', 'Barba')) x(nome, servico);
  PERFORM pg_temp.igual('3) usa antes de pagar', pg_temp.concluir('g1'), 'completed 0');
  SELECT string_agg(v.valor_centavos::text, ' ' ORDER BY v.valor_centavos) INTO v_antes
    FROM private.valores_do_uso_do_clube v WHERE v.subscription_id = pg_temp.id('clube') AND v.periodo = 2;
  PERFORM pg_temp.igual('3) preços do primeiro uso', v_antes, '2077 3461');
  UPDATE public.services SET price = 900 WHERE id = pg_temp.id('Barba');
  PERFORM pg_temp.sou('recepcao');
  PERFORM pg_temp.igual('3) paga depois', pg_temp.receber('clube', v_hoje - 3, 'p5'), 'ok');
  PERFORM pg_temp.igual('3) não recalculou', (SELECT string_agg(v.valor_centavos::text, ' ' ORDER BY v.valor_centavos)
    FROM private.valores_do_uso_do_clube v WHERE v.subscription_id = pg_temp.id('clube') AND v.periodo = 2), v_antes);
  PERFORM pg_temp.igual('3) corte', pg_temp.concluir('g2'), 'completed 0');
  PERFORM pg_temp.igual('3) barba', pg_temp.concluir('g3'), 'completed 0');
  PERFORM pg_temp.igual('3) a soma é o valor pago', (SELECT count(*) || ' ' || sum(u.base_centavos)
    FROM private.usos_do_clube u WHERE u.subscription_id = pg_temp.id('clube') AND u.periodo = 2), '3 9001');
END $congelado$;
ROLLBACK TO SAVEPOINT congelado;

-- 7) e 10) receber e encerrar no fim, por papel
SAVEPOINT renovar;
SELECT pg_temp.igual('7) cedo demais', (SELECT pg_temp.receber('clube', p.fim, 'p5') FROM private.periodos_do_clube p,
  LATERAL (SELECT pg_temp.sou('recepcao')) q WHERE p.id = pg_temp.id('p1')), 'CEDO_DEMAIS');
SELECT pg_temp.vence_em('clube', 10);
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
DO $renovar$
DECLARE n text; v_fim date := pg_temp.hoje() + 10;
BEGIN
  FOREACH n IN ARRAY ARRAY['ana_conta', 'bruna_conta', 'estranho', 'dona_b'] LOOP
    PERFORM pg_temp.sou(n);
    PERFORM pg_temp.igual('10) ' || n || ' recebe', pg_temp.receber('clube', v_fim, 'p5'), 'forbidden');
    PERFORM pg_temp.igual('10) ' || n || ' encerra', pg_temp.encerrar('clube', false, 0, 'p6'), 'forbidden');
    PERFORM pg_temp.igual('10) ' || n || ' encerra na hora', pg_temp.encerrar('clube', true, 0, 'p6'), 'forbidden');
  END LOOP;
  FOREACH n IN ARRAY ARRAY['recepcao', 'gerente', 'admin'] LOOP
    PERFORM pg_temp.sou(n);
    PERFORM pg_temp.igual('10) ' || n || ' encerra na hora', pg_temp.encerrar('clube', true, 0, 'p6'), 'forbidden');
    PERFORM pg_temp.igual('10) ' || n || ' devolve', pg_temp.encerrar('clube', true, 100, 'p6'), 'forbidden');
    PERFORM pg_temp.igual('10) ' || n || ' vê quanto devolver', pg_temp.ler('clube') ->> 'devolvivel_centavos', NULL);
  END LOOP;
  PERFORM pg_temp.sou('recepcao');
  PERFORM pg_temp.igual('10) a recepção encerra no fim', pg_temp.encerrar('clube', false, 0, 'p6'), 'forbidden');
  PERFORM pg_temp.igual('7) recebe', pg_temp.receber('clube', v_fim, 'p5'), 'ok');
  PERFORM pg_temp.igual('7) o mesmo pedido', pg_temp.receber('clube', v_fim, 'p5'), 'ok repetido');
  PERFORM pg_temp.sou('socia');
  PERFORM pg_temp.igual('7) outra pessoa, a mesma tela', pg_temp.receber('clube', v_fim, 'p7'), 'JA_RECEBIDO');
  PERFORM pg_temp.igual('7) a sócia vê os dois períodos', pg_temp.ler('clube') ->> 'devolvivel_centavos', '18002');
  PERFORM pg_temp.sou('gerente');
  PERFORM pg_temp.igual('7) a gerência encerra no fim', pg_temp.encerrar('clube', false, 0, 'p6'), 'ok');
  PERFORM pg_temp.igual('7) o mesmo pedido', pg_temp.encerrar('clube', false, 0, 'p6'), 'ok repetido');
  PERFORM pg_temp.igual('7) o pedido do fim não vira devolução', pg_temp.tenta(format(
    'SELECT public.brizu_encerrar_clube(%L, true, 100, ''pix'', ''pediu para sair'', %L)', pg_temp.id('clube'), pg_temp.id('p6'))), 'forbidden');
  PERFORM pg_temp.igual('7) situação', pg_temp.ler('clube') ->> 'situacao', 'nao_renova');
  PERFORM pg_temp.igual('7) não renova', pg_temp.receber('clube', (pg_temp.ler('clube') ->> 'pago_ate')::date, 'p7'), 'NAO_RENOVA');
END $renovar$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
SELECT pg_temp.igual('7) receitas do clube', (SELECT count(*) || ' ' || sum(amount_cents) FROM public.finance_entries
  WHERE shop_id = pg_temp.id('loja') AND kind = 'income' AND clube_periodo_id IS NOT NULL), '2 18002');
ROLLBACK TO SAVEPOINT renovar;

-- 10) cada papel do atendimento recebe; administração e gerência encerram no fim; dona e sócia, na hora
DO $papeis$
DECLARE n text;
BEGIN
  FOREACH n IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao'] LOOP
    BEGIN
      PERFORM pg_temp.vence_em('clube', 5);
      PERFORM pg_temp.sou(n);
      PERFORM pg_temp.igual('10) ' || n || ' recebe', pg_temp.receber('clube', pg_temp.hoje() + 5, 'p8'), 'ok');
      PERFORM pg_temp.igual('10) ' || n || ' encerra no fim', pg_temp.encerrar('clube', false, 0, 'p9'),
        CASE n WHEN 'recepcao' THEN 'forbidden' ELSE 'ok' END);
      PERFORM pg_temp.igual('10) ' || n || ' encerra na hora', pg_temp.encerrar('clube', true, 0, 'p10'),
        CASE WHEN n IN ('dona', 'socia') THEN 'ok' ELSE 'forbidden' END);
      RAISE EXCEPTION 'desfaz' USING ERRCODE = 'P0099';
    EXCEPTION WHEN SQLSTATE 'P0099' THEN NULL;
    END;
  END LOOP;
END $papeis$;

-- 9) na hora, com devolução
SAVEPOINT devolver;
DELETE FROM private.usos_do_clube;
DO $devolver$
BEGIN
  PERFORM pg_temp.sou('dona');
  PERFORM pg_temp.igual('9) acima do pago', pg_temp.encerrar('clube', true, 9002, 'p11'), 'ACIMA_DO_SALDO');
  PERFORM pg_temp.igual('9) devolução sem encerrar', pg_temp.encerrar('clube', false, 100, 'p11'), '22023');
  PERFORM pg_temp.igual('9) como pagou', (pg_temp.ler('clube') -> 'pagos')::text, '[{"forma": "pix", "valor_centavos": 9001}]');
  PERFORM pg_temp.igual('9) devolve', pg_temp.encerrar('clube', true, 9001, 'p11'), 'ok');
  PERFORM pg_temp.igual('9) o mesmo pedido', pg_temp.encerrar('clube', true, 9001, 'p11'), 'ok repetido');
  PERFORM pg_temp.igual('9) o mesmo pedido com outro valor', pg_temp.encerrar('clube', true, 1, 'p11'), 'PEDIDO_DE_OUTRA_VENDA');
  PERFORM pg_temp.igual('9) outro pedido', pg_temp.encerrar('clube', true, 9001, 'p12'), 'ENCERRADO');
  PERFORM pg_temp.igual('9) uma saída', (SELECT count(*) || ' ' || sum(amount_cents) FROM public.finance_entries
    WHERE shop_id = pg_temp.id('loja') AND kind = 'expense'), '1 9001');
  PERFORM pg_temp.marcar('depois', 'Corte', pg_temp.hoje());
  PERFORM pg_temp.igual('9) o benefício parou', pg_temp.concluir('depois'), 'completed 80');
END $devolver$;
ROLLBACK TO SAVEPOINT devolver;

-- 8) plano do estabelecimento vencido, e depois suspenso pela plataforma
SAVEPOINT vencido;
DELETE FROM private.usos_do_clube;
SELECT pg_temp.vence_em('clube', 5);
SELECT pg_temp.marcar('vencido', 'Corte', pg_temp.hoje());
SET LOCAL session_replication_role = replica;
UPDATE public.shops SET plan = 'free', trial_ends_at = now() - interval '1 day' WHERE id = pg_temp.id('loja');
SET LOCAL session_replication_role = origin;
DO $vencido$
BEGIN
  PERFORM pg_temp.sou('dona');
  PERFORM pg_temp.igual('8) não recebe', pg_temp.receber('clube', pg_temp.hoje() + 5, 'p8'), 'SOMENTE_LEITURA');
  PERFORM pg_temp.igual('8) não inclui', pg_temp.incluir('caio', 'plano', 'pix', 'p8'), 'SOMENTE_LEITURA');
  PERFORM pg_temp.igual('8) lê', public.brizu_clubes_do_estabelecimento(pg_temp.id('loja')) ->> 'pode_receber', 'false');
  PERFORM pg_temp.igual('8) o pago vale', pg_temp.concluir('vencido'), 'completed 0');
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.sou('dona');
  PERFORM pg_temp.igual('8) suspenso não encerra', pg_temp.encerrar('clube', true, 0, 'p9'), 'shop_is_read_only');
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET suspensa_em = NULL WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.igual('8) vencido encerra e devolve', pg_temp.encerrar('clube', true, 1000, 'p9'), 'ok');
END $vencido$;
ROLLBACK TO SAVEPOINT vencido;

-- A27) encerrar "no fim do período" nunca cai no passado por causa de atraso (migração 20261124003646). "No fim do período" = o
-- fim do último ciclo efetivamente pago; atrasado vai para o fim da carência (pago_ate + 30, a mesma do lapso automático), não
-- para a hora. O ramo "na hora" segue encerrando já. O benefício acompanha acaba_em.
SAVEPOINT a27;
DO $a27$
DECLARE v_hoje date := pg_temp.hoje();
BEGIN
  -- a) em dia: o encerramento agendado cai no fim do ciclo pago
  BEGIN
    DELETE FROM private.usos_do_clube;
    PERFORM pg_temp.vence_em('clube', 10);
    PERFORM pg_temp.sou('gerente');
    PERFORM pg_temp.igual('A27 a) em dia, pago no futuro', pg_temp.ler('clube') ->> 'pago_ate', (v_hoje + 10)::text);
    PERFORM pg_temp.igual('A27 a) gerência agenda o fim', pg_temp.encerrar('clube', false, 0, 'p9'), 'ok');
    PERFORM pg_temp.igual('A27 a) acaba no fim do ciclo pago', pg_temp.ler('clube') ->> 'acaba_em', (v_hoje + 10)::text);
    PERFORM pg_temp.igual('A27 a) não renova', pg_temp.ler('clube') ->> 'situacao', 'nao_renova');
    RAISE EXCEPTION 'desfaz' USING ERRCODE = 'P0099';
  EXCEPTION WHEN SQLSTATE 'P0099' THEN NULL;
  END;

  -- b) e d) atrasado: cai no fim da carência a partir do último ciclo pago (pago_ate + 30), NÃO na hora; o benefício marcado
  -- antes da pausa vale até acaba_em e corta exatamente nele
  BEGIN
    DELETE FROM private.usos_do_clube;
    PERFORM pg_temp.vence_em('clube', -10);
    PERFORM pg_temp.sou('gerente');
    PERFORM pg_temp.igual('A27 b) pausado antes de agendar', pg_temp.ler('clube') ->> 'situacao', 'pausado');
    PERFORM pg_temp.igual('A27 b) gerência agenda o fim', pg_temp.encerrar('clube', false, 0, 'p9'), 'ok');
    PERFORM pg_temp.igual('A27 b) acaba no fim da carência, não hoje', pg_temp.ler('clube') ->> 'acaba_em', (v_hoje + 20)::text);
    PERFORM pg_temp.igual('A27 b) não renova (não encerrado)', pg_temp.ler('clube') ->> 'situacao', 'nao_renova');
    -- marcado antes da pausa: 10 dias após o fim do pago, o benefício ainda vale (sob o bug, acaba_em era passado e cortava já)
    PERFORM pg_temp.marcar('a27_antes', 'Corte', v_hoje, now() - interval '20 days');
    PERFORM pg_temp.igual('A27 d) vale até acaba_em', pg_temp.concluir('a27_antes'), 'completed 0');
    -- em acaba_em o benefício corta
    PERFORM pg_temp.marcar('a27_fim', 'Corte', v_hoje + 20, now() - interval '20 days');
    PERFORM pg_temp.igual('A27 d) corta em acaba_em', pg_temp.concluir('a27_fim'), 'completed 80');
    RAISE EXCEPTION 'desfaz' USING ERRCODE = 'P0099';
  EXCEPTION WHEN SQLSTATE 'P0099' THEN NULL;
  END;

  -- c) atrasado "na hora": encerra já, acaba_em = hoje, e o benefício para (pedido explícito da dona do clube)
  BEGIN
    DELETE FROM private.usos_do_clube;
    PERFORM pg_temp.vence_em('clube', -5);
    PERFORM pg_temp.sou('dona');
    PERFORM pg_temp.igual('A27 c) na hora encerra', pg_temp.encerrar('clube', true, 0, 'p10'), 'ok');
    PERFORM pg_temp.igual('A27 c) acaba hoje', pg_temp.ler('clube') ->> 'acaba_em', v_hoje::text);
    PERFORM pg_temp.igual('A27 c) encerrado', pg_temp.ler('clube') ->> 'situacao', 'encerrado');
    PERFORM pg_temp.marcar('a27_dep', 'Corte', v_hoje);
    PERFORM pg_temp.igual('A27 c) o benefício parou', pg_temp.concluir('a27_dep'), 'completed 80');
    RAISE EXCEPTION 'desfaz' USING ERRCODE = 'P0099';
  EXCEPTION WHEN SQLSTATE 'P0099' THEN NULL;
  END;

  -- e) personas: no clube atrasado, agendar o fim segue sendo da gestão; a recepção não encerra
  BEGIN
    PERFORM pg_temp.vence_em('clube', -10);
    PERFORM pg_temp.sou('recepcao');
    PERFORM pg_temp.igual('A27 e) a recepção não agenda o fim', pg_temp.encerrar('clube', false, 0, 'p11'), 'forbidden');
    PERFORM pg_temp.sou('gerente');
    PERFORM pg_temp.igual('A27 e) a gerência agenda o fim', pg_temp.encerrar('clube', false, 0, 'p11'), 'ok');
    RAISE EXCEPTION 'desfaz' USING ERRCODE = 'P0099';
  EXCEPTION WHEN SQLSTATE 'P0099' THEN NULL;
  END;

  -- f) atraso de mais de 30 dias: o clube já lapsou (situação 'encerrado'), então agendar o fim é recusado antes do UPDATE e
  -- acaba_em nunca recebe data retroativa (a invariante "nunca no passado" vale porque o ramo nem chega a gravar)
  BEGIN
    DELETE FROM private.usos_do_clube;
    PERFORM pg_temp.vence_em('clube', -40);
    PERFORM pg_temp.sou('gerente');
    PERFORM pg_temp.igual('A27 f) já lapsou', pg_temp.ler('clube') ->> 'situacao', 'encerrado');
    PERFORM pg_temp.igual('A27 f) agendar o fim é recusado', pg_temp.encerrar('clube', false, 0, 'p12'), 'ENCERRADO');
    PERFORM pg_temp.igual('A27 f) acaba_em continua nulo (sem data retroativa)', pg_temp.ler('clube') ->> 'acaba_em', NULL);
    RAISE EXCEPTION 'desfaz' USING ERRCODE = 'P0099';
  EXCEPTION WHEN SQLSTATE 'P0099' THEN NULL;
  END;

  -- g) fronteira: o pago vence exatamente hoje (pago_ate = hoje). Não é "em dia" (em_dia é _hoje < pago_ate), então cai na
  -- carência: acaba_em = hoje + 30, não hoje
  BEGIN
    DELETE FROM private.usos_do_clube;
    PERFORM pg_temp.vence_em('clube', 0);
    PERFORM pg_temp.sou('gerente');
    PERFORM pg_temp.igual('A27 g) vence hoje, atrasado', pg_temp.ler('clube') ->> 'situacao', 'atrasado');
    PERFORM pg_temp.igual('A27 g) gerência agenda o fim', pg_temp.encerrar('clube', false, 0, 'p11'), 'ok');
    PERFORM pg_temp.igual('A27 g) acaba no fim da carência, não hoje', pg_temp.ler('clube') ->> 'acaba_em', (v_hoje + 30)::text);
    PERFORM pg_temp.igual('A27 g) não renova', pg_temp.ler('clube') ->> 'situacao', 'nao_renova');
    RAISE EXCEPTION 'desfaz' USING ERRCODE = 'P0099';
  EXCEPTION WHEN SQLSTATE 'P0099' THEN NULL;
  END;
END $a27$;
ROLLBACK TO SAVEPOINT a27;

-- 11) e 12)
SELECT pg_temp.igual('11) ' || papel || ' em ' || tabela, has_table_privilege(papel, tabela, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')::text, 'false')
  FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) papel,
       unnest(ARRAY['private.periodos_do_clube', 'private.usos_do_clube', 'private.valores_do_uso_do_clube']) tabela;
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
DO $api$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.sou('dona');
  BEGIN
    INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date, clube_periodo_id)
    VALUES (pg_temp.id('loja'), 'income', 1, pg_temp.hoje(), pg_temp.id('p1'));
    RAISE EXCEPTION 'FALHOU: 11) a API vinculou uma receita ao clube' USING ERRCODE = 'P0002';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- desconto depois da venda: o valor recebido não muda nem some pela mão da recepção
  PERFORM pg_temp.sou('recepcao');
  PERFORM pg_temp.igual('11) a recepção muda o valor recebido', pg_temp.gravaria(format(
    'UPDATE public.finance_entries SET amount_cents = 1 WHERE clube_periodo_id = %L', pg_temp.id('p1'))), 'permission denied for table finance_entries');
  PERFORM pg_temp.igual('11) a recepção apaga o recebido', pg_temp.gravaria(format(
    'DELETE FROM public.finance_entries WHERE clube_periodo_id = %L', pg_temp.id('p1'))), 'permission denied for table finance_entries');
  PERFORM pg_temp.sou('bruna_conta');
  r := public.brizu_meus_clubes();
  PERFORM pg_temp.igual('12) a Bruna vê o dela', concat_ws(' ', jsonb_array_length(r), r #>> '{0,plano}', r #>> '{0,situacao}'), '1 Clube prova em_dia');
  PERFORM pg_temp.igual('12) com o que resta', pg_temp.saldo(r -> 0), 'Barba 1/1, Corte 2/2');
  PERFORM pg_temp.sou('caio_conta');
  PERFORM pg_temp.igual('12) o Caio não vê', public.brizu_meus_clubes()::text, '[]');
  PERFORM pg_temp.sou('estranho');
  PERFORM pg_temp.igual('12) o estranho não vê', public.brizu_meus_clubes()::text, '[]');
END $api$;
SET LOCAL ROLE anon;
SELECT pg_temp.sou('anon');
SELECT pg_temp.igual('10) anon ' || x.nome, x.veio, 'permission denied for function ' || x.rotina)
  FROM (VALUES ('inclui', pg_temp.incluir('caio', 'plano', 'pix', 'p12'), 'brizu_incluir_no_clube'),
               ('recebe', pg_temp.receber('clube', current_date, 'p12'), 'brizu_receber_clube'),
               ('encerra', pg_temp.encerrar('clube', false, 0, 'p12'), 'brizu_encerrar_clube'),
               ('lê', pg_temp.tenta(format('SELECT public.brizu_clubes_do_estabelecimento(%L)', pg_temp.id('loja'))), 'brizu_clubes_do_estabelecimento'),
               ('lê os próprios', pg_temp.tenta('SELECT public.brizu_meus_clubes()'), 'brizu_meus_clubes')) x(nome, veio, rotina);

ROLLBACK;
