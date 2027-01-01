-- F27-2 B2 (20261124002550): remarcar o horário pelo link.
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
  $f$ SELECT ('00000000-0000-4000-b200-' || lpad(n::text, 12, '0'))::uuid $f$;
CREATE FUNCTION pg_temp.h(n int) RETURNS text LANGUAGE sql IMMUTABLE AS
  $f$ SELECT encode(sha256(convert_to('b2-token-' || n, 'UTF8')), 'hex') $f$;
-- daqui a _d dias, _h horas no relógio da loja
CREATE FUNCTION pg_temp.t(_d int, _h numeric) RETURNS timestamptz LANGUAGE sql STABLE AS
  $f$ SELECT (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo')
              + make_interval(days => _d, mins => (_h * 60)::int)) AT TIME ZONE 'America/Sao_Paulo' $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(int), pg_temp.h(int), pg_temp.t(int, numeric)
  TO authenticated, anon, service_role;

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT pg_temp.id(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'b2-' || n || '@teste.invalid', now(), now(), now()
  FROM generate_series(1, 3) n;
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, timezone) VALUES
  (ARRAY['barbearia'], pg_temp.id(100), pg_temp.id(1), 'Remarca A', 'verif-remarca-a', 'active', 'America/Sao_Paulo'),
  (ARRAY['barbearia'], pg_temp.id(200), pg_temp.id(2), 'Remarca B', 'verif-remarca-b', 'canceled', 'America/Sao_Paulo'),
  (ARRAY['barbearia'], pg_temp.id(300), pg_temp.id(3), 'Remarca C', 'verif-remarca-c', 'active', 'America/Sao_Paulo');
-- suspensa pela plataforma: só vencida, ela encerraria o que existe (20261124003389)
UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id(200);
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
SELECT pg_temp.id(s), d, '08:00', '20:00', false
  FROM unnest(ARRAY[100, 200, 300]) s, generate_series(0, 6) d
ON CONFLICT (shop_id, weekday)
  DO UPDATE SET opens_at = '08:00', closes_at = '20:00', closed = false, break_start = NULL, break_end = NULL;
-- A cobra taxa dentro de 24 h; C não cobra nada, mas não deixa remarcar em cima da hora
INSERT INTO public.barber_cancellation_policies
  (shop_id, free_window_hours, partial_window_hours, partial_percent, no_show_percent, enabled)
VALUES (pg_temp.id(100), 24, 2, 50, 100, true), (pg_temp.id(300), 240, 0, 0, 0, true);

SET LOCAL session_replication_role = replica;
INSERT INTO public.professionals (id, shop_id, name) VALUES
  (pg_temp.id(101), pg_temp.id(100), 'Mateo'), (pg_temp.id(201), pg_temp.id(200), 'Bia'),
  (pg_temp.id(301), pg_temp.id(300), 'Rui');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES
  (pg_temp.id(103), pg_temp.id(100), 'Corte', 50, 30), (pg_temp.id(203), pg_temp.id(200), 'Escova', 60, 30),
  (pg_temp.id(303), pg_temp.id(300), 'Barba', 40, 30);
INSERT INTO public.clients (id, shop_id, name, phone)
SELECT pg_temp.id(s * 10 + 4), pg_temp.id(s), 'Segredo ' || s, '619710000' || s / 10
  FROM unnest(ARRAY[100, 200, 300]) s;
INSERT INTO public.appointments
  (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, client_confirmed_at)
SELECT pg_temp.id(3000 + n), pg_temp.id(s), pg_temp.id(s + 1), pg_temp.id(s + 3), pg_temp.id(s * 10 + 4),
       i, i + interval '30 minutes', 'confirmed', 50, CASE WHEN n = 1 THEN now() END
  FROM (VALUES
    (1, 100, pg_temp.t(5, 9)),        -- remarca
    (2, 100, pg_temp.t(5, 11)),       -- ocupa o choque
    (3, 100, pg_temp.t(6, 9)),        -- pago online
    (4, 100, now() + interval '5 hours'),  -- dentro da janela com taxa
    (5, 100, pg_temp.t(6, 13)),       -- token revogado
    (6, 200, pg_temp.t(5, 9)),        -- loja suspensa
    (7, 300, pg_temp.t(5, 9))         -- sem taxa, dentro da janela de remarcar
  ) v(n, s, i);
SET LOCAL session_replication_role = origin;

INSERT INTO public.customer_payments (shop_id, appointment_id, amount_cents, method, provider, status)
VALUES (pg_temp.id(100), pg_temp.id(3003), 1000, 'PIX', 'WOOVI', 'PAID');
INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at)
VALUES (pg_temp.id(100), pg_temp.id(101), pg_temp.t(7, 9), pg_temp.t(7, 10));
INSERT INTO public.appointment_holds (shop_id, professional_id, held_by, starts_at, ends_at, expires_at)
VALUES (pg_temp.id(100), pg_temp.id(101), pg_temp.id(2), pg_temp.t(7, 11), pg_temp.t(7, 12),
        now() + interval '1 hour');

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $criar$
BEGIN
  FOR i IN 1..7 LOOP
    PERFORM public.brizu_criar_link_do_horario(pg_temp.id(3000 + i), pg_temp.h(i));
  END LOOP;
END $criar$;
RESET ROLE;
UPDATE private.brizu_links_do_horario SET revogado_em = now() WHERE token_hash = decode(pg_temp.h(5), 'hex');

SET LOCAL ROLE service_role;
DO $recusas$
DECLARE
  caso record;
  r text;
BEGIN
  FOR caso IN SELECT * FROM (VALUES
    ('choque', 1, pg_temp.t(5, 11), 'slot_taken'),
    ('fora do expediente', 1, pg_temp.t(7, 6), 'outside_business_hours'),
    ('bloqueio da agenda', 1, pg_temp.t(7, 9), 'blocked'),
    ('reserva de outra pessoa', 1, pg_temp.t(7, 11), 'horario_reservado_pagamento'),
    ('no passado', 1, now() - interval '1 day', 'invalid_date'),
    ('sem data', 1, NULL::timestamptz, 'invalid_date'),
    ('infinito', 1, 'infinity'::timestamptz, 'invalid_date'),
    ('pago online', 3, pg_temp.t(8, 9), 'pago_online'),
    ('janela com taxa', 4, pg_temp.t(8, 9), 'janela'),
    ('token revogado', 5, pg_temp.t(8, 9), 'invalido'),
    ('token errado', 99, pg_temp.t(8, 9), 'invalido'),
    ('loja suspensa', 6, pg_temp.t(8, 9), 'loja_indisponivel'),
    ('janela sem taxa', 7, pg_temp.t(12, 9), 'janela')
  ) v(nome, n, quando, esperado) LOOP
    r := public.brizu_link_remarcar(pg_temp.h(caso.n), caso.quando);
    IF r IS DISTINCT FROM caso.esperado THEN
      RAISE EXCEPTION 'FALHOU: % respondeu % (esperado %)', caso.nome, r, caso.esperado;
    END IF;
  END LOOP;
  -- a tela sabe antes: cancelar pode, remarcar não (janela sem taxa)
  IF (public.brizu_horario_pelo_link(pg_temp.h(7))->>'nao_cancela') IS NOT NULL
     OR public.brizu_horario_pelo_link(pg_temp.h(7))->>'nao_remarca' IS DISTINCT FROM 'janela' THEN
    RAISE EXCEPTION 'FALHOU: janela sem taxa = %', public.brizu_horario_pelo_link(pg_temp.h(7));
  END IF;
  IF public.brizu_link_para_horarios(pg_temp.h(1))->>'professional_id' <> pg_temp.id(101)::text
     OR public.brizu_link_para_horarios(pg_temp.h(3)) IS NOT NULL
     OR public.brizu_link_para_horarios(pg_temp.h(7)) IS NOT NULL
     OR public.brizu_link_para_horarios(pg_temp.h(99)) IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: dados para os horários livres';
  END IF;
END $recusas$;
RESET ROLE;

DO $intacto$
BEGIN
  IF EXISTS (SELECT 1 FROM public.appointments
              WHERE id = pg_temp.id(3001) AND starts_at <> pg_temp.t(5, 9)) THEN
    RAISE EXCEPTION 'FALHOU: uma recusa mexeu no horário';
  END IF;
END $intacto$;

-- uma remarcação anterior feita por alguém da casa
SET LOCAL session_replication_role = replica;
UPDATE public.appointments SET rescheduled_by = pg_temp.id(1), agendado_por = pg_temp.id(1)
 WHERE id = pg_temp.id(3001);
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE service_role;
DO $mesmo$
BEGIN
  -- o mesmo horário não conta para o limite
  IF public.brizu_link_remarcar(pg_temp.h(1), pg_temp.t(5, 9)) <> 'remarcado'
     OR public.brizu_link_remarcar(pg_temp.h(1), pg_temp.t(8, 10)) <> 'remarcado' THEN
    RAISE EXCEPTION 'FALHOU: não remarcou';
  END IF;
END $mesmo$;
RESET ROLE;

DO $gravado$
BEGIN
  IF (SELECT (starts_at = pg_temp.t(8, 10), ends_at - starts_at = interval '30 minutes',
              rescheduled_at IS NOT NULL, rescheduled_by IS NULL, client_confirmed_at IS NULL,
              status::text)
        FROM public.appointments WHERE id = pg_temp.id(3001))
     IS DISTINCT FROM (true, true, true, true, true, 'confirmed'::text) THEN
    RAISE EXCEPTION 'FALHOU: registro da remarcação';
  END IF;
  IF (SELECT count(*) FROM public.appointment_status_history h
       WHERE h.appointment_id = pg_temp.id(3001) AND h.evento = 'horario'
         AND h.origem = 'cliente' AND h.motivo = 'link' AND h.feito_por IS NULL) <> 1 THEN
    RAISE EXCEPTION 'FALHOU: histórico sem a origem pelo link';
  END IF;
END $gravado$;

SET LOCAL ROLE service_role;
DO $limite$
DECLARE r text;
BEGIN
  IF public.brizu_link_remarcar(pg_temp.h(1), pg_temp.t(9, 10)) <> 'remarcado' THEN
    RAISE EXCEPTION 'FALHOU: a segunda remarcação';
  END IF;
  r := public.brizu_link_remarcar(pg_temp.h(1), pg_temp.t(10, 10));
  IF r <> 'limite' THEN
    RAISE EXCEPTION 'FALHOU: terceira remarcação = %', r;
  END IF;
  -- outro lembrete (outro link do mesmo horário) não ganha mais remarcações
  PERFORM public.brizu_criar_link_do_horario(pg_temp.id(3001), pg_temp.h(111));
  IF public.brizu_link_remarcar(pg_temp.h(111), pg_temp.t(10, 10)) <> 'limite'
     OR public.brizu_horario_pelo_link(pg_temp.h(111))->>'nao_remarca' <> 'limite'
     OR public.brizu_horario_pelo_link(pg_temp.h(111))->>'nao_cancela' IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: o limite é por horário, e cancelar continua valendo';
  END IF;
END $limite$;
RESET ROLE;

-- remarcar logado (aqui a dona, que agendou) passa a registrar quem foi: a
-- agenda deixa de dizer "pelo link"
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(1))::text, true);
DO $logada$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.reschedule_appointment_authorized(pg_temp.id(3001), pg_temp.t(12, 10));
  IF NOT r.ok THEN
    RAISE EXCEPTION 'FALHOU: remarcar logado = %', r.error;
  END IF;
END $logada$;
RESET ROLE;
DO $quem$
BEGIN
  IF (SELECT rescheduled_by FROM public.appointments WHERE id = pg_temp.id(3001))
     IS DISTINCT FROM pg_temp.id(1) THEN
    RAISE EXCEPTION 'FALHOU: remarcação logada ficou como se fosse pelo link';
  END IF;
END $quem$;

-- pela API, só o servidor
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(1))::text, true);
DO $logado$
DECLARE chamada text;
BEGIN
  FOREACH chamada IN ARRAY ARRAY[
    'SELECT public.brizu_link_remarcar(pg_temp.h(1), pg_temp.t(11, 10))',
    'SELECT public.brizu_link_para_horarios(pg_temp.h(1))',
    'SELECT * FROM private.brizu_remarcar_nucleo(pg_temp.id(3001), pg_temp.t(11, 10), pg_temp.id(100), pg_temp.id(101), NULL, NULL)'
  ] LOOP
    BEGIN
      EXECUTE chamada;
      RAISE EXCEPTION 'FALHOU: authenticated executou %', chamada;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END $logado$;
SET LOCAL ROLE anon;
DO $anonimo$
BEGIN
  BEGIN
    PERFORM public.brizu_link_remarcar(pg_temp.h(1), pg_temp.t(11, 10));
    RAISE EXCEPTION 'FALHOU: anônimo remarcou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $anonimo$;
RESET ROLE;

-- quem remarca não passa a função para ninguém por engano
DO $porta$
BEGIN
  IF has_function_privilege('anon', 'public.reschedule_appointment_authorized(uuid,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated',
          'private.brizu_remarcar_nucleo(uuid,timestamptz,uuid,uuid,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FALHOU: porta aberta na remarcação';
  END IF;
END $porta$;

SELECT 'OK: remarcar pelo link';
ROLLBACK;
