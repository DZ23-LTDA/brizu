-- "Usar sessão" com quem atendeu (migração 20261124003183), no banco EM VIGOR:
--   1) recepção, gerente e dona usam; com profissional e serviço nasce a comissão, com a mesma conta e o mesmo contador
--      do atendimento agendado; sem profissional, a sessão conta no número e não gera;
--   2) o mesmo pedido duas vezes gasta uma sessão só;
--   3) recusas sem gastar sessão: profissional inativo ou de outro estabelecimento, serviço inativo, ausente ou que o
--      pacote não cobre, pedido vazio, pacote esgotado; profissional, outra dona e anon não usam;
--   4) consume_package_session não é mais do navegador;
--   5) a SOFIA segue reservando com pacote pelo servidor, e a sessão dela gera comissão ao ser concluída;
--   6) taxa zero e regra desligada: a sessão fica com quem atendeu e não gera comissão. Quem só tem essas sessões não é
--      excluído, e excluir o estabelecimento inteiro continua passando.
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
CREATE FUNCTION pg_temp.vender(_nome text, _sessoes integer, _pago integer) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_pacote uuid; v_cp uuid;
BEGIN
  INSERT INTO public.service_packages (shop_id, name, total_sessions, service_ids)
  SELECT pg_temp.id('loja'), 'Pacote ' || _nome, _sessoes, array_agg(s.id) FROM public.services s
   WHERE s.shop_id = pg_temp.id('loja') AND s.active RETURNING id INTO v_pacote;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, price_paid_cents)
  VALUES (pg_temp.id('loja'), pg_temp.id('cliente'), v_pacote, _sessoes, _pago) RETURNING id INTO v_cp;
  INSERT INTO ids VALUES (_nome, v_cp);
END $f$;
-- as comissões do pacote, por sessão: "sessão base taxa valor", e as sessões usadas
CREATE FUNCTION pg_temp.pacote(_nome text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT cp.sessions_used || ' usadas: ' || coalesce((
    SELECT string_agg(concat_ws(' ', c.sessao_do_pacote, c.base_centavos, trim_scale(c.percentual), trim_scale(c.amount)), ', '
                      ORDER BY c.sessao_do_pacote)
      FROM public.commissions c WHERE c.client_package_id = cp.id), 'nada')
    FROM public.client_packages cp WHERE cp.id = pg_temp.id(_nome)
$f$;
-- quem atendeu cada sessão do pacote
CREATE FUNCTION pg_temp.quem(_nome text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT string_agg(s.numero || ' ' || coalesce(pr.name, 'ninguém'), ', ' ORDER BY s.numero)
    FROM private.sessoes_atendidas_do_pacote s LEFT JOIN public.professionals pr ON pr.id = s.professional_id
   WHERE s.client_package_id = pg_temp.id(_nome)
$f$;
CREATE FUNCTION pg_temp.usar(_pacote text, _quem text, _servico text, _pedido uuid DEFAULT gen_random_uuid()) RETURNS text
LANGUAGE sql AS $f$
  SELECT CASE WHEN r.ok THEN 'ok ' || r.sessions_left || CASE WHEN r.ja_usada THEN ' de novo' ELSE '' END ELSE r.error END
    FROM public.brizu_usar_sessao_do_pacote(pg_temp.id(_pacote), _pedido, pg_temp.id(_quem), pg_temp.id(_servico)) r
$f$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;

DO $monta$
DECLARE n text; v uuid; v_loja uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona','socia','gerente','recepcao','ana_conta','dona_b'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
  END LOOP;
  INSERT INTO auth.users (id, email) SELECT i.id, 'prova-usar-' || i.id || '@teste.invalid' FROM ids i;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Usar B', 'prova-usar-b-' || replace(pg_temp.id('dona_b')::text, '-', ''),
          'active', now() + interval '10 days', 'America/Sao_Paulo');
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone, bookings_enabled)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Usar A', 'prova-usar-a-' || replace(pg_temp.id('dona')::text, '-', ''),
          'active', now() + interval '10 days', 'America/Sao_Paulo', true) RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('gerente'), 'manager'),
    (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('ana_conta'), 'professional')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, user_id, active, commission_pct)
  VALUES (v_loja, 'Ana', pg_temp.id('ana_conta'), true, 40) RETURNING id INTO v;
  INSERT INTO ids VALUES ('ana', v);
  FOREACH n IN ARRAY ARRAY['corte', 'barba', 'zero'] LOOP
    INSERT INTO public.services (shop_id, name, price, duration_minutes, active, commission_pct)
    VALUES (v_loja, n, 80, 30, true, CASE n WHEN 'barba' THEN 10 WHEN 'zero' THEN 0 END) RETURNING id INTO v;
    INSERT INTO ids VALUES (n, v);
    INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, pg_temp.id('ana'), v);
  END LOOP;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente Sigilosa', '11955550000') RETURNING id INTO v;
  INSERT INTO ids VALUES ('cliente', v);
  INSERT INTO public.professionals (shop_id, name, active, commission_pct)
  VALUES (v_loja, 'Bia', true, 40) RETURNING id INTO v;
  INSERT INTO ids VALUES ('bia', v);
  INSERT INTO public.professionals (shop_id, name, active, commission_pct)
  VALUES (v_loja, 'Saiu', false, 40) RETURNING id INTO v;
  INSERT INTO ids VALUES ('inativa', v);
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active)
  VALUES (v_loja, 'Saiu do cardápio', 50, 30, true) RETURNING id INTO v;
  INSERT INTO ids VALUES ('servico_inativo', v);
  INSERT INTO public.professionals (shop_id, name, active, commission_pct)
  SELECT s.id, 'De B', true, 40 FROM public.shops s WHERE s.owner_id = pg_temp.id('dona_b') RETURNING id INTO v;
  INSERT INTO ids VALUES ('de_b', v);
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '00:00', '23:59', false FROM generate_series(0, 6) d;
  SET LOCAL session_replication_role = origin;
END $monta$;

SELECT pg_temp.vender('p', 4, 10001);
SELECT pg_temp.vender('so_barba', 1, 9000);
SELECT pg_temp.vender('sofia', 2, 8000);
SELECT pg_temp.vender('sem_comissao', 3, 9000);
UPDATE public.service_packages SET service_ids = ARRAY[pg_temp.id('barba')]
 WHERE id = (SELECT package_id FROM public.client_packages WHERE id = pg_temp.id('so_barba'));
-- estava no pacote vendido e saiu do cardápio depois
UPDATE public.services SET active = false WHERE id = pg_temp.id('servico_inativo');

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

DO $equipe$
DECLARE v_pedido uuid := gen_random_uuid(); n text;
BEGIN
  -- 1) e 2)
  PERFORM pg_temp.sou('recepcao');
  PERFORM pg_temp.igual('1) recepção', pg_temp.usar('p', 'ana', 'corte', v_pedido), 'ok 3');
  PERFORM pg_temp.igual('2) o mesmo pedido', pg_temp.usar('p', 'ana', 'corte', v_pedido), 'ok 3 de novo');
  PERFORM pg_temp.igual('2) uma sessão só', pg_temp.pacote('p'), '1 usadas: 1 2500 40 10');
  PERFORM pg_temp.sou('gerente');
  PERFORM pg_temp.igual('1) ninguém da equipe', pg_temp.usar('p', NULL, NULL), 'ok 2');
  PERFORM pg_temp.sou('dona');
  PERFORM pg_temp.igual('1) taxa do serviço', pg_temp.usar('p', 'ana', 'barba'), 'ok 1');

  -- 3)
  PERFORM pg_temp.igual('3) inativa', pg_temp.usar('p', 'inativa', 'corte'), 'profissional_invalido');
  PERFORM pg_temp.igual('3) de outro estabelecimento', pg_temp.usar('p', 'de_b', 'corte'), 'profissional_invalido');
  PERFORM pg_temp.igual('3) serviço inativo', pg_temp.usar('p', 'ana', 'servico_inativo'), 'servico_invalido');
  PERFORM pg_temp.igual('3) sem serviço', pg_temp.usar('p', 'ana', NULL), 'servico_invalido');
  PERFORM pg_temp.igual('3) serviço fora do pacote', pg_temp.usar('so_barba', 'ana', 'corte'), 'servico_invalido');
  PERFORM pg_temp.igual('3) sem pedido', pg_temp.usar('p', 'ana', 'corte', NULL), 'pedido_obrigatorio');
  FOREACH n IN ARRAY ARRAY['ana_conta', 'dona_b'] LOOP
    PERFORM pg_temp.sou(n);
    BEGIN
      PERFORM pg_temp.usar('p', 'ana', 'corte');
      RAISE EXCEPTION 'FALHOU: % usou a sessão', n USING ERRCODE = 'P0002';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  PERFORM pg_temp.igual('3) nada gasto', pg_temp.pacote('p'), '3 usadas: 1 2500 40 10, 3 2500 10 2.5');
  PERFORM pg_temp.sou('dona');
  PERFORM pg_temp.igual('1) a última leva o centavo', pg_temp.usar('p', 'ana', 'corte'), 'ok 0');
  -- a última sessão já deixa o pacote 'depleted'; quem tenta depois recebe not_active
  PERFORM pg_temp.igual('3) esgotado', pg_temp.usar('p', 'ana', 'corte'), 'not_active');
  PERFORM pg_temp.igual('1) contas, e a recusa não mudou nada', pg_temp.pacote('p'), '4 usadas: 1 2500 40 10, 3 2500 10 2.5, 4 2501 40 10');
  PERFORM pg_temp.igual('1) quem atendeu', pg_temp.quem('p'), '1 Ana, 2 ninguém, 3 Ana, 4 Ana');

  -- 6)
  PERFORM pg_temp.igual('6) taxa zero', pg_temp.usar('sem_comissao', 'bia', 'zero'), 'ok 2');
  PERFORM public.brizu_definir_comissao_em_pacote(pg_temp.id('loja'), false);
  PERFORM pg_temp.igual('6) regra desligada', pg_temp.usar('sem_comissao', 'bia', 'corte'), 'ok 1');
  PERFORM public.brizu_definir_comissao_em_pacote(pg_temp.id('loja'), true);
  PERFORM pg_temp.igual('6) quem atendeu', pg_temp.quem('sem_comissao'), '1 Bia, 2 Bia');
  PERFORM pg_temp.igual('6) sem comissão', pg_temp.pacote('sem_comissao'), '2 usadas: nada');

  -- 4)
  BEGIN
    PERFORM public.consume_package_session(pg_temp.id('sofia'));
    RAISE EXCEPTION 'FALHOU: o navegador chamou consume_package_session' USING ERRCODE = 'P0002';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $equipe$;

SET LOCAL ROLE anon;
SELECT pg_temp.sou('anon');
DO $anon$
BEGIN
  PERFORM pg_temp.usar('sofia', NULL, NULL);
  RAISE EXCEPTION 'FALHOU: anon usou a sessão' USING ERRCODE = 'P0002';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $anon$;

-- 5) a Sofia, como o servidor a chama
RESET ROLE;
RESET SESSION AUTHORIZATION;
DO $exclusao$
DECLARE v_b uuid := (SELECT s.id FROM public.shops s WHERE s.owner_id = pg_temp.id('dona_b')); v_pacote uuid; v_cliente uuid; v_cp uuid;
BEGIN
  BEGIN
    DELETE FROM public.professionals WHERE id = pg_temp.id('bia');
    RAISE EXCEPTION 'FALHOU: 6) excluiu quem tem sessão atendida' USING ERRCODE = 'P0002';
  EXCEPTION WHEN foreign_key_violation THEN
    PERFORM pg_temp.igual('6) a recusa', SQLERRM, 'Este profissional tem sessões de pacote no histórico. Desative em vez de excluir.');
  END;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_b, 'Cliente B', '11955550001') RETURNING id INTO v_cliente;
  -- a loja nasce sem serviços e o pacote exige um
  WITH s AS (INSERT INTO public.services (shop_id, name, price, duration_minutes)
             VALUES (v_b, 'Corte B', 40, 30) RETURNING id)
  INSERT INTO public.service_packages (shop_id, name, total_sessions, service_ids)
  SELECT v_b, 'Pacote B', 1, array_agg(s.id) FROM s RETURNING id INTO v_pacote;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, price_paid_cents)
  VALUES (v_b, v_cliente, v_pacote, 1, 1000) RETURNING id INTO v_cp;
  PERFORM private.brizu_numerar_sessao_do_pacote(v_cp, NULL, pg_temp.id('de_b'));
  DELETE FROM public.shops WHERE id = v_b;
  PERFORM pg_temp.igual('6) estabelecimento excluído inteiro', (SELECT count(*)::text FROM private.sessoes_atendidas_do_pacote s
    WHERE s.client_package_id = v_cp OR s.professional_id = pg_temp.id('de_b')), '0');
END $exclusao$;
UPDATE public.shops SET marketplace_visible = true, city = 'Prova' WHERE id = pg_temp.id('loja');
UPDATE public.services SET public_visible = true WHERE shop_id = pg_temp.id('loja');
UPDATE public.client_packages SET expires_at = now() + interval '90 days' WHERE id = pg_temp.id('sofia');
WITH c AS (INSERT INTO public.whatsapp_conversations (shop_id, phone) VALUES (pg_temp.id('loja'), '11955550000') RETURNING id),
     m AS (INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
           SELECT c.id, pg_temp.id('loja'), 'inbound', 'pode marcar' FROM c RETURNING id)
INSERT INTO ids SELECT 'mensagem', m.id FROM m;
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE service_role;
SELECT pg_temp.sou('servidor');
DO $sofia$
DECLARE r record; v_dia timestamptz := (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '5 days 9 hours') AT TIME ZONE 'America/Sao_Paulo';
BEGIN
  SELECT * INTO r FROM public.sofia_reservar_por_mensagem(pg_temp.id('mensagem'), gen_random_uuid(), pg_temp.id('loja'),
    pg_temp.id('ana'), pg_temp.id('corte'), pg_temp.id('cliente'), v_dia, v_dia + interval '30 minutes', 80);
  IF NOT r.ok OR NOT r.pacote_consumido THEN RAISE EXCEPTION 'FALHOU: 5) a Sofia não reservou com o pacote: %', row_to_json(r); END IF;
  PERFORM pg_temp.igual('5) reservada', pg_temp.pacote('sofia'), '1 usadas: nada');
  PERFORM public.complete_appointment_with_consumption(r.reserva_id, pg_temp.id('dona'));
  PERFORM pg_temp.igual('5) concluída', pg_temp.pacote('sofia'), '1 usadas: 1 4000 40 16');
END $sofia$;

ROLLBACK;
