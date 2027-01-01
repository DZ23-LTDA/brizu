-- F27-7 (20261124002520): medição de retorno. Só totais para quem gerencia; passos
-- contados sem dado pessoal; gravação direta na marketplace_analytics fechada.
BEGIN;
-- nada daqui pode segurar o banco
SET LOCAL statement_timeout = '60s';

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'só roda no banco local';
  END IF;
END $guarda$;

CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS
  $f$ SELECT ('00000000-0000-4000-a000-' || lpad(n::text, 12, '0'))::uuid $f$;
CREATE FUNCTION pg_temp.hoje() RETURNS date LANGUAGE sql STABLE AS
  $f$ SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(int), pg_temp.hoje() TO authenticated, anon, service_role;

-- 1 dona A, 2 gerente A, 3 recepção A, 4 profissional A, 5 super_admin, 6 dona B
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT pg_temp.id(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'medicao-' || n || '@teste.invalid', now(), now(), now()
  FROM generate_series(1, 6) n;
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id(5), 'super_admin');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, timezone) VALUES
  (ARRAY['barbearia'], pg_temp.id(100), pg_temp.id(1), 'Medição A', 'verif-medicao-a', 'active', 'America/Sao_Paulo'),
  (ARRAY['barbearia'], pg_temp.id(200), pg_temp.id(6), 'Medição B', 'verif-medicao-b', 'active', 'America/Sao_Paulo');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  (pg_temp.id(100), pg_temp.id(2), 'manager'),
  (pg_temp.id(100), pg_temp.id(3), 'reception'),
  (pg_temp.id(100), pg_temp.id(4), 'professional');

SET LOCAL session_replication_role = replica;
INSERT INTO public.professionals (id, shop_id, name) VALUES
  (pg_temp.id(101), pg_temp.id(100), 'Mateo'), (pg_temp.id(201), pg_temp.id(200), 'Bia');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES
  (pg_temp.id(103), pg_temp.id(100), 'Corte', 50, 30), (pg_temp.id(203), pg_temp.id(200), 'Escova', 60, 30);
INSERT INTO public.clients (id, shop_id, name, phone)
SELECT pg_temp.id(1000 + n), pg_temp.id(100), 'Cliente ' || n, '+55119300' || lpad(n::text, 5, '0')
  FROM generate_series(1, 12) n;
INSERT INTO public.clients (id, shop_id, name, phone)
VALUES (pg_temp.id(2001), pg_temp.id(200), 'Cliente B', '+5511940000001');

CREATE FUNCTION pg_temp.visita(
  _ficha int, _dias int, _status public.appointment_status DEFAULT 'completed',
  _minuto int DEFAULT 0, _loja int DEFAULT 100
) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE _ini timestamptz;
BEGIN
  _ini := ((pg_temp.hoje() - _dias) + time '10:00' + make_interval(mins => (_ficha % 100) + _minuto))
          AT TIME ZONE 'America/Sao_Paulo';
  INSERT INTO public.appointments
    (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status)
  VALUES (pg_temp.id(_loja), pg_temp.id(_loja + 1), pg_temp.id(_loja + 3), pg_temp.id(_ficha),
          _ini, _ini + interval '20 seconds', _status);
END $f$;

-- voltou dentro dos 60 dias
SELECT pg_temp.visita(1001, 100), pg_temp.visita(1001, 70);
-- voltou no limite exato (60 dias depois)
SELECT pg_temp.visita(1002, 120), pg_temp.visita(1002, 60);
-- voltou um dia tarde demais
SELECT pg_temp.visita(1003, 130), pg_temp.visita(1003, 69);
-- não voltou
SELECT pg_temp.visita(1004, 90);
-- dois atendimentos no MESMO dia não são volta
SELECT pg_temp.visita(1005, 90), pg_temp.visita(1005, 90, 'completed', 2);
-- bordas da janela: 150 e 60 entram
SELECT pg_temp.visita(1006, 150), pg_temp.visita(1007, 60);
-- fora da janela: 151 (antiga demais) e 59 (ainda não teve 60 dias)
SELECT pg_temp.visita(1008, 151), pg_temp.visita(1009, 59);
-- volta que foi falta ou cancelamento não conta
SELECT pg_temp.visita(1010, 100), pg_temp.visita(1010, 80, 'no_show'), pg_temp.visita(1010, 75, 'canceled');
-- só falta: não entra na conta
SELECT pg_temp.visita(1011, 100, 'no_show');
-- outra loja não se mistura
SELECT pg_temp.visita(2001, 100, 'completed', 0, 200), pg_temp.visita(2001, 90, 'completed', 0, 200);
SET LOCAL session_replication_role = origin;

-- passos: o servidor conta; dois iguais somam; loja que não existe não cria nada
SET LOCAL ROLE service_role;
SELECT public.brizu_contar_passo(pg_temp.id(100), 'booking_started'),
       public.brizu_contar_passo(pg_temp.id(100), 'booking_started'),
       public.brizu_contar_passo(pg_temp.id(100), 'service_selected'),
       public.brizu_contar_passo(pg_temp.id(200), 'booking_started'),
       public.brizu_contar_passo(pg_temp.id(999), 'booking_started');
DO $passo$
BEGIN
  PERFORM public.brizu_contar_passo(pg_temp.id(100), 'qualquer_coisa');
  RAISE EXCEPTION 'FALHOU: passo desconhecido foi aceito';
EXCEPTION WHEN check_violation THEN NULL;
END $passo$;
RESET ROLE;

-- um passo antigo fica fora do período
INSERT INTO private.brizu_passos_do_agendamento VALUES
  (pg_temp.id(100), pg_temp.hoje() - 7, 'booking_started', 100),
  (pg_temp.id(100), pg_temp.hoje() - 6, 'time_selected', 3);

DO $gravado$
BEGIN
  IF (SELECT total FROM private.brizu_passos_do_agendamento
       WHERE shop_id = pg_temp.id(100) AND dia = pg_temp.hoje() AND passo = 'booking_started') <> 2
     OR EXISTS (SELECT 1 FROM private.brizu_passos_do_agendamento WHERE shop_id = pg_temp.id(999))
  THEN
    RAISE EXCEPTION 'FALHOU: contagem gravada';
  END IF;
END $gravado$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(1))::text, true);
DO $dona$
DECLARE r jsonb;
BEGIN
  r := public.brizu_medicao_de_retorno(pg_temp.id(100), 7);
  -- coorte: 1001 a 1007 e 1010; voltaram: 1001 e 1002
  IF (r->>'clientes')::int <> 8 OR (r->>'voltaram')::int <> 2 THEN
    RAISE EXCEPTION 'FALHOU: volta em 60 dias = %', r;
  END IF;
  IF r->'passos' <> '{"booking_started": 2, "service_selected": 1, "time_selected": 3}'::jsonb THEN
    RAISE EXCEPTION 'FALHOU: passos de 7 dias = %', r->'passos';
  END IF;
  r := public.brizu_medicao_de_retorno(pg_temp.id(100), 8);
  IF (r->'passos'->>'booking_started')::int <> 102 THEN
    RAISE EXCEPTION 'FALHOU: passos de 8 dias = %', r->'passos';
  END IF;
  IF r::text ~* 'cliente [0-9]|\+55|0000-4000' THEN
    RAISE EXCEPTION 'FALHOU: a medição devolveu dado de pessoa: %', r;
  END IF;
  -- período absurdo é limitado, não estoura
  PERFORM public.brizu_medicao_de_retorno(pg_temp.id(100), 0),
          public.brizu_medicao_de_retorno(pg_temp.id(100), 100000);
END $dona$;

CREATE FUNCTION pg_temp.deve_recusar(_loja uuid, quem text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    PERFORM public.brizu_medicao_de_retorno(_loja, 30);
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN;
  END;
  RAISE EXCEPTION 'FALHOU: % leu a medição', quem;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.deve_recusar(uuid, text) TO authenticated, anon;

SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(2))::text, true);
SELECT public.brizu_medicao_de_retorno(pg_temp.id(100), 30) IS NOT NULL;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(3))::text, true);
SELECT pg_temp.deve_recusar(pg_temp.id(100), 'a recepção');
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(4))::text, true);
SELECT pg_temp.deve_recusar(pg_temp.id(100), 'o profissional');
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(5))::text, true);
SELECT pg_temp.deve_recusar(pg_temp.id(100), 'o super_admin da plataforma');
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(6))::text, true);
SELECT pg_temp.deve_recusar(pg_temp.id(100), 'a dona de outra loja');

-- logado não conta passo, não lê a contagem e não grava evento direto
DO $fechado$
BEGIN
  BEGIN
    PERFORM public.brizu_contar_passo(pg_temp.id(100), 'booking_started');
    RAISE EXCEPTION 'FALHOU: authenticated contou passo';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM count(*) FROM private.brizu_passos_do_agendamento;
    RAISE EXCEPTION 'FALHOU: authenticated leu a tabela de passos';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.marketplace_analytics (shop_id, event_type) VALUES (pg_temp.id(100), 'shop_view');
    RAISE EXCEPTION 'FALHOU: authenticated gravou direto';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $fechado$;

SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT pg_temp.deve_recusar(pg_temp.id(100), 'o anônimo');
DO $anonimo$
BEGIN
  BEGIN
    PERFORM public.brizu_contar_passo(pg_temp.id(100), 'booking_started');
    RAISE EXCEPTION 'FALHOU: anônimo contou passo';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.marketplace_analytics (shop_id, event_type, metadata)
    VALUES (pg_temp.id(100), 'shop_view', '{"telefone": "x"}');
    RAISE EXCEPTION 'FALHOU: anônimo gravou direto';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $anonimo$;

SET LOCAL ROLE service_role;
INSERT INTO public.marketplace_analytics (shop_id, event_type) VALUES (pg_temp.id(100), 'shop_view');
RESET ROLE;

-- as duas camadas, uma a uma: sem privilégio de escrita E sem política de escrita
DO $camadas$
BEGIN
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) papel,
                  unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) acao
     WHERE has_table_privilege(papel, 'public.marketplace_analytics', acao)
  ) THEN
    RAISE EXCEPTION 'FALHOU: sobrou privilégio de escrita na marketplace_analytics';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'marketplace_analytics' AND permissive = 'PERMISSIVE' AND cmd <> 'SELECT'
  ) THEN
    RAISE EXCEPTION 'FALHOU: sobrou política de escrita na marketplace_analytics';
  END IF;
END $camadas$;

SELECT 'OK: medição de retorno';
ROLLBACK;
