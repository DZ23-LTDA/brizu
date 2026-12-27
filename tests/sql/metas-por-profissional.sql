-- Metas do mês por profissional (migração 20261124003441), no banco EM VIGOR. O estabelecimento fica em Rio Branco
-- (UTC-5), para o dia dele não ser o de São Paulo nem o do servidor.
--   1) o realizado é o do ranking de Relatórios, mais as sessões de pacote à parte; falta não conta;
--   2) ATAQUE: atendimento às 23h30 do último dia do mês, no relógio daqui, não cai no mês seguinte;
--   3) devolução aparece ao lado e não desconta; de atendimento que não contou, não aparece; ausência só de dia inteiro;
--   4) definir, repetir o mesmo pedido, mudar e tirar: a pessoa vê a meta de agora e a anterior;
--   5) ATAQUE: administração, gerência, recepção, profissional, cliente, estranho, ex-membro, outra dona e anon não leem a
--      equipe, não definem e não repetem; só o profissional lê a própria, e em outro estabelecimento não lê nada;
--   6) ATAQUE: definir em mês encerrado, para inativo, para gente de outro estabelecimento, zero e mês longe é recusado;
--   7) repetir copia só para quem a dona ainda não decidiu: não troca a meta definida nem devolve a que ela tirou;
--   8) ATAQUE: no plano gratuito a dona lê e não muda;
--   9) a API não toca na tabela;
--  10) a dona que também atende define e vê a própria meta.
-- Roda numa transação e DESFAZ tudo, como supabase_admin (a prova por papel precisa de authenticator).
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE meses (nome text PRIMARY KEY, dia date NOT NULL) ON COMMIT DROP;
INSERT INTO meses
SELECT v.nome, (date_trunc('month', now() AT TIME ZONE 'America/Rio_Branco') + v.n * interval '1 month')::date
  FROM (VALUES ('passado', -1), ('este', 0), ('proximo', 1), ('longe', 2)) v(nome, n);
GRANT SELECT ON ids, meses TO PUBLIC;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.mes(_nome text) RETURNS date LANGUAGE sql STABLE AS
  $f$ SELECT m.dia FROM meses m WHERE m.nome = _nome $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo;
  END IF;
END $f$;
CREATE FUNCTION pg_temp.sou(_nome text) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.jwt.claims', CASE _nome WHEN 'anon' THEN '{"role":"anon"}'
    ELSE jsonb_build_object('role', 'authenticated', 'sub', (SELECT i.id FROM ids i WHERE i.nome = _nome))::text END, true)
$f$;
-- 'ok' ou o código da recusa
CREATE FUNCTION pg_temp.tenta(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE _sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END $f$;
CREATE FUNCTION pg_temp.definir(_quem text, _mes text, _valor integer, _atendimentos integer) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(format('SELECT public.brizu_definir_meta(%L, %L, %L, %L, %L)',
    pg_temp.id('loja'), pg_temp.id(_quem), pg_temp.mes(_mes), _valor, _atendimentos))
$f$;
CREATE FUNCTION pg_temp.pessoa(_quem text, _mes text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT p FROM jsonb_array_elements(public.brizu_metas_da_equipe(pg_temp.id('loja'), pg_temp.mes(_mes)) -> 'profissionais') p
   WHERE p ->> 'id' = pg_temp.id(_quem)::text
$f$;
-- "atendimentos sessões quantidade devolvido"
CREATE FUNCTION pg_temp.numeros(_quem text, _mes text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' ', p #>> '{realizado,atendimentos_centavos}', p #>> '{realizado,sessoes_centavos}',
                   p #>> '{realizado,atendimentos}', p ->> 'devolvido_centavos')
    FROM pg_temp.pessoa(_quem, _mes) p
$f$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;

DO $monta$
DECLARE n text; v uuid; v_loja uuid; v_pacote uuid; v_receita uuid; v_este date := pg_temp.mes('este');
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona','socia','admin','gerente','recepcao','ana_conta','bia_conta','dona_b','cliente_conta','estranho'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
  END LOOP;
  INSERT INTO auth.users (id, email) SELECT i.id, 'prova-metas-' || i.id || '@teste.invalid' FROM ids i;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Metas B', 'prova-metas-b-' || replace(pg_temp.id('dona_b')::text, '-', ''),
          'active', now() + interval '10 days', 'America/Sao_Paulo') RETURNING id INTO v;
  INSERT INTO ids VALUES ('loja_b', v);
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v, 'De B', true) RETURNING id INTO v;
  INSERT INTO ids VALUES ('de_b', v);
  -- outro fuso só existe aqui, dentro da transação da prova
  ALTER TABLE public.shops DROP CONSTRAINT IF EXISTS shops_timezone_unico_chk;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Metas A', 'prova-metas-a-' || replace(pg_temp.id('dona')::text, '-', ''),
          'active', now() + interval '10 days', 'America/Rio_Branco') RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
    (v_loja, pg_temp.id('ana_conta'), 'professional'), (v_loja, pg_temp.id('bia_conta'), 'professional')
  ON CONFLICT DO NOTHING;
  FOREACH n IN ARRAY ARRAY['ana', 'bia', 'saiu'] LOOP
    INSERT INTO public.professionals (shop_id, name, active, user_id)
    VALUES (v_loja, initcap(n), n <> 'saiu', pg_temp.id(n || '_conta')) RETURNING id INTO v;
    INSERT INTO ids VALUES (n, v);
  END LOOP;
  INSERT INTO public.clients (shop_id, name, phone, user_id, auth_user_id)
  VALUES (v_loja, 'Cliente', '11955550000', pg_temp.id('cliente_conta'), pg_temp.id('cliente_conta')) RETURNING id INTO v;
  INSERT INTO ids VALUES ('cliente', v);
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 30) RETURNING id INTO v;
  INSERT INTO ids VALUES ('corte', v);

  -- da Ana: dois com preço, um de pacote e uma falta neste mês; um às 23h30 do último dia do mês passado
  FOR n, v IN SELECT x.nome, gen_random_uuid() FROM unnest(ARRAY['a1', 'a2', 'sessao', 'falta', 'virada']) x(nome) LOOP
    INSERT INTO ids VALUES (n, v);
  END LOOP;
  INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
  SELECT pg_temp.id(x.nome), v_loja, pg_temp.id('ana'), pg_temp.id('cliente'), pg_temp.id('corte'),
         (v_este + x.quando) AT TIME ZONE 'America/Rio_Branco', (v_este + x.quando + interval '20 minutes') AT TIME ZONE 'America/Rio_Branco',
         x.situacao::public.appointment_status, x.preco
    FROM (VALUES ('a1', interval '0', 'completed', 100.00), ('a2', interval '9 hours', 'completed', 50.55),
                 ('sessao', interval '10 hours', 'completed', 0), ('falta', interval '11 hours', 'no_show', 999),
                 ('virada', interval '-30 minutes', 'completed', 70)) x(nome, quando, situacao, preco);

  -- pacote de R$ 100,01 em 2: a 1ª sessão é do atendimento acima; a 2ª é baixa manual da Bia, sem comissão
  INSERT INTO public.service_packages (shop_id, name, total_sessions) VALUES (v_loja, 'Dois', 2) RETURNING id INTO v_pacote;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used, price_paid_cents)
  VALUES (v_loja, pg_temp.id('cliente'), v_pacote, 2, 2, 10001) RETURNING id INTO v_pacote;
  INSERT INTO private.sessoes_atendidas_do_pacote (client_package_id, numero, appointment_id, professional_id)
  VALUES (v_pacote, 1, pg_temp.id('sessao'), pg_temp.id('ana')), (v_pacote, 2, NULL, pg_temp.id('bia'));

  -- devoluções neste mês: R$ 20,00 do a2 (contou) e R$ 30,00 do sinal da falta (não contou)
  FOR n, v IN SELECT x.nome, pg_temp.id(x.nome) FROM unnest(ARRAY['a2', 'falta']) x(nome) LOOP
    INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date, appointment_id)
    VALUES (v_loja, 'income', 5000, v_este, v) RETURNING id INTO v_receita;
    INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date, devolve_receita_id)
    VALUES (v_loja, 'expense', CASE n WHEN 'a2' THEN 2000 ELSE 3000 END, v_este, v_receita);
  END LOOP;

  -- férias da Ana do fim do mês passado ao dia 3; e um almoço, que não é ausência
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title)
  SELECT v_loja, pg_temp.id('ana'), (v_este + x.de) AT TIME ZONE 'America/Rio_Branco', (v_este + x.ate) AT TIME ZONE 'America/Rio_Branco', x.titulo
    FROM (VALUES (interval '-5 days', interval '3 days', 'Férias'), (interval '10 days 12 hours', interval '10 days 13 hours', 'Almoço')) x(de, ate, titulo);
  SET LOCAL session_replication_role = origin;
END $monta$;

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

DO $prova$
DECLARE n text; r jsonb; v jsonb;
BEGIN
  PERFORM pg_temp.sou('dona');
  -- 1) e 3)
  PERFORM pg_temp.igual('1) Ana', pg_temp.numeros('ana', 'este'), '15055 5000 3 2000');
  PERFORM pg_temp.igual('1) Bia, baixa manual', pg_temp.numeros('bia', 'este'), '0 5001 1 0');
  SELECT p INTO v FROM jsonb_array_elements(public.brizu_relatorio_da_loja(pg_temp.id('loja'), pg_temp.mes('este'),
    pg_temp.mes('proximo') - 1) -> 'profissionais') p WHERE p ->> 'nome' = 'Ana';
  PERFORM pg_temp.igual('1) o mesmo de Relatórios', concat_ws(' ', v ->> 'centavos', v ->> 'quantidade'), '15055 3');
  PERFORM pg_temp.igual('3) ausência', (pg_temp.pessoa('ana', 'este') -> 'ausencias')::text,
    jsonb_build_array(jsonb_build_object('de', pg_temp.mes('este'), 'ate', pg_temp.mes('este') + 2))::text);
  -- 2)
  PERFORM pg_temp.igual('2) a virada ficou no mês passado', pg_temp.numeros('ana', 'passado'), '7000 0 1 0');

  -- 4)
  PERFORM pg_temp.igual('4) define', pg_temp.definir('ana', 'este', 500000, NULL), 'ok');
  PERFORM pg_temp.igual('4) o mesmo pedido', pg_temp.definir('ana', 'este', 500000, NULL), 'ok');
  PERFORM pg_temp.igual('4) sem mudança', pg_temp.pessoa('ana', 'este') #>> '{meta,alterada}', NULL);
  PERFORM pg_temp.sou('socia');
  PERFORM pg_temp.igual('4) a sócia muda', pg_temp.definir('ana', 'este', 600000, 80), 'ok');
  PERFORM pg_temp.sou('ana_conta');
  r := public.brizu_minha_meta(pg_temp.id('loja'));
  PERFORM pg_temp.igual('4) a Ana vê a meta', concat_ws(' ', r ->> 'mes', r #>> '{meta,valor_centavos}', r #>> '{meta,atendimentos}',
    r #>> '{meta,alterada,dia}', r #>> '{meta,alterada,antes,valor_centavos}', r #>> '{realizado,atendimentos_centavos}'),
    concat_ws(' ', pg_temp.mes('este'), 600000, 80, (now() AT TIME ZONE 'America/Rio_Branco')::date, 500000, 15055));
  PERFORM pg_temp.igual('4) e não vê devolução', (r ? 'devolvido_centavos')::text, 'false');

  -- 5)
  PERFORM pg_temp.sou('bia_conta');
  PERFORM pg_temp.igual('5) a Bia não vê a da Ana', public.brizu_minha_meta(pg_temp.id('loja'))::text, NULL);
  PERFORM pg_temp.sou('ana_conta');
  PERFORM pg_temp.igual('5) em outro estabelecimento', public.brizu_minha_meta(pg_temp.id('loja_b'))::text, NULL);
  FOREACH n IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'ana_conta', 'dona_b', 'cliente_conta', 'estranho'] LOOP
    PERFORM pg_temp.sou(n);
    IF n <> 'ana_conta' THEN
      PERFORM pg_temp.igual('5) ' || n || ' não tem meta própria', public.brizu_minha_meta(pg_temp.id('loja'))::text, NULL);
    END IF;
    PERFORM pg_temp.igual('5) ' || n || ' lê a equipe', pg_temp.tenta(format('SELECT public.brizu_metas_da_equipe(%L, %L)',
      pg_temp.id('loja'), pg_temp.mes('este'))), '42501');
    PERFORM pg_temp.igual('5) ' || n || ' define', pg_temp.definir('ana', 'este', 1, NULL), '42501');
    PERFORM pg_temp.igual('5) ' || n || ' repete', pg_temp.tenta(format('SELECT public.brizu_repetir_metas(%L, %L)',
      pg_temp.id('loja'), pg_temp.mes('proximo'))), '42501');
  END LOOP;

  -- 6)
  PERFORM pg_temp.sou('dona');
  PERFORM pg_temp.igual('6) mês encerrado', pg_temp.definir('ana', 'passado', 100, NULL), '22023');
  PERFORM pg_temp.igual('6) mês longe', pg_temp.definir('ana', 'longe', 100, NULL), '22023');
  PERFORM pg_temp.igual('6) inativo', pg_temp.definir('saiu', 'este', 100, NULL), '22023');
  PERFORM pg_temp.igual('6) de outro estabelecimento', pg_temp.definir('de_b', 'este', 100, NULL), '22023');
  PERFORM pg_temp.igual('6) valor zero', pg_temp.definir('ana', 'este', 0, NULL), '22023');
  PERFORM pg_temp.igual('6) quantidade zero', pg_temp.definir('ana', 'este', NULL, 0), '22023');
  PERFORM pg_temp.igual('6) dia do meio', pg_temp.tenta(format('SELECT public.brizu_definir_meta(%L, %L, %L, 1, NULL)',
    pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.mes('este') + 1)), '22023');
  PERFORM pg_temp.igual('6) o encerrado se lê', public.brizu_metas_da_equipe(pg_temp.id('loja'), pg_temp.mes('passado')) ->> 'bloqueio', 'mes_encerrado');
  PERFORM pg_temp.igual('6) nada mudou', pg_temp.pessoa('ana', 'este') #>> '{meta,valor_centavos}', '600000');

  -- 7) a Bia já tem a dela no próximo mês: só a Ana é copiada
  PERFORM pg_temp.igual('7) Bia neste mês', pg_temp.definir('bia', 'este', NULL, 10), 'ok');
  PERFORM pg_temp.igual('7) Bia no próximo', pg_temp.definir('bia', 'proximo', NULL, 20), 'ok');
  PERFORM pg_temp.igual('7) repetíveis', public.brizu_metas_da_equipe(pg_temp.id('loja'), pg_temp.mes('proximo')) ->> 'repetiveis', '1');
  PERFORM pg_temp.igual('7) copiadas', public.brizu_repetir_metas(pg_temp.id('loja'), pg_temp.mes('proximo'))::text, '1');
  PERFORM pg_temp.igual('7) de novo', public.brizu_repetir_metas(pg_temp.id('loja'), pg_temp.mes('proximo'))::text, '0');
  PERFORM pg_temp.igual('7) Ana', concat_ws(' ', pg_temp.pessoa('ana', 'proximo') #>> '{meta,valor_centavos}',
    pg_temp.pessoa('ana', 'proximo') #>> '{meta,atendimentos}'), '600000 80');
  PERFORM pg_temp.igual('7) Bia ficou com a dela', pg_temp.pessoa('bia', 'proximo') #>> '{meta,atendimentos}', '20');
  PERFORM pg_temp.igual('7) a Bia sai do próximo mês', pg_temp.definir('bia', 'proximo', NULL, NULL), 'ok');
  PERFORM pg_temp.igual('7) a tirada não volta', public.brizu_repetir_metas(pg_temp.id('loja'), pg_temp.mes('proximo'))::text, '0');

  -- 4) tirar
  PERFORM pg_temp.igual('4) tira', pg_temp.definir('bia', 'este', NULL, NULL), 'ok');
  PERFORM pg_temp.igual('4) sem meta', jsonb_typeof(pg_temp.pessoa('bia', 'este') -> 'meta'), 'null');
  PERFORM pg_temp.sou('bia_conta');
  PERFORM pg_temp.igual('4) e sem cartão', public.brizu_minha_meta(pg_temp.id('loja'))::text, NULL);
END $prova$;

SET LOCAL ROLE anon;
SELECT pg_temp.sou('anon');
SELECT pg_temp.igual('5) anon ' || x.nome, pg_temp.tenta(x.pedido), '42501')
  FROM (VALUES ('equipe', format('SELECT public.brizu_metas_da_equipe(%L, %L)', pg_temp.id('loja'), pg_temp.mes('este'))),
               ('minha', format('SELECT public.brizu_minha_meta(%L)', pg_temp.id('loja'))),
               ('repetir', format('SELECT public.brizu_repetir_metas(%L, %L)', pg_temp.id('loja'), pg_temp.mes('este')))) x(nome, pedido);

-- 4) o registro diz quem mudou, e o pedido repetido não criou linha; 9) a API não toca na tabela
RESET ROLE;
RESET SESSION AUTHORIZATION;
SELECT pg_temp.igual('4) registro', (SELECT string_agg(i.nome || ' ' || m.valor_centavos, ', ' ORDER BY m.id)
  FROM private.metas_dos_profissionais m JOIN ids i ON i.id = m.definida_por
 WHERE m.professional_id = pg_temp.id('ana') AND m.mes = pg_temp.mes('este')), 'dona 500000, socia 600000');
SELECT pg_temp.igual('9) ' || papel, has_table_privilege(papel, 'private.metas_dos_profissionais',
  'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')::text, 'false') FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) papel;

-- 5) a Ana tem meta e a vê (caso 4); fora da equipe, não vê nem a dela
SAVEPOINT saiu_da_equipe;
DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('ana_conta');
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT pg_temp.sou('ana_conta');
SELECT pg_temp.igual('5) ex-membro lê a própria', public.brizu_minha_meta(pg_temp.id('loja'))::text, NULL);
SELECT pg_temp.igual('5) ex-membro define', pg_temp.definir('ana', 'este', 1, NULL), '42501');
SELECT pg_temp.igual('5) ex-membro ' || x.nome, pg_temp.tenta(format('SELECT public.%I(%L, %L)', x.nome, pg_temp.id('loja'), pg_temp.mes('este'))), '42501')
  FROM (VALUES ('brizu_metas_da_equipe'), ('brizu_repetir_metas')) x(nome);
ROLLBACK TO SAVEPOINT saiu_da_equipe;

-- 10) a dona que também atende define e vê a própria meta, na equipe e no painel dela
SAVEPOINT dona_atende;
SET LOCAL session_replication_role = replica;
WITH ficha AS (
  INSERT INTO public.professionals (shop_id, name, active, user_id)
  VALUES (pg_temp.id('loja'), 'Dona', true, pg_temp.id('dona')) RETURNING id
)
INSERT INTO ids SELECT 'dona_ficha', id FROM ficha;
SET LOCAL session_replication_role = origin;
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT pg_temp.sou('dona');
SELECT pg_temp.igual('10) sem meta, sem cartão', public.brizu_minha_meta(pg_temp.id('loja'))::text, NULL);
SELECT pg_temp.igual('10) define a própria', pg_temp.definir('dona_ficha', 'este', 300000, NULL), 'ok');
SELECT pg_temp.igual('10) vê na equipe', pg_temp.pessoa('dona_ficha', 'este') #>> '{meta,valor_centavos}', '300000');
SELECT pg_temp.igual('10) vê no painel', public.brizu_minha_meta(pg_temp.id('loja')) #>> '{meta,valor_centavos}', '300000');
ROLLBACK TO SAVEPOINT dona_atende;

-- 8) o teste acabou e não há plano pago
SET LOCAL session_replication_role = replica;
UPDATE public.shops SET plan = 'free', trial_ends_at = now() - interval '1 day' WHERE id = pg_temp.id('loja');
SET LOCAL session_replication_role = origin;
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT pg_temp.sou('dona');
SELECT pg_temp.igual('8) lê', (public.brizu_metas_da_equipe(pg_temp.id('loja'), pg_temp.mes('este')) ->> 'bloqueio')
  || ' ' || (pg_temp.pessoa('ana', 'este') #>> '{meta,valor_centavos}'), 'plano 600000');
SELECT pg_temp.igual('8) não define', pg_temp.definir('ana', 'este', 1, NULL), '42501');
SELECT pg_temp.igual('8) não repete', pg_temp.tenta(format('SELECT public.brizu_repetir_metas(%L, %L)',
  pg_temp.id('loja'), pg_temp.mes('proximo'))), '42501');

ROLLBACK;
