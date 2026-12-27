-- F27-4A (20261124002580): pelo WhatsApp, só o horário do próprio telefone.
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
  $f$ SELECT ('00000000-0000-4000-f274-' || lpad(n::text, 12, '0'))::uuid $f$;
-- daqui a _d dias, _h horas no relógio da loja
CREATE FUNCTION pg_temp.t(_d int, _h numeric) RETURNS timestamptz LANGUAGE sql STABLE AS
  $f$ SELECT (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo')
              + make_interval(days => _d, mins => (_h * 60)::int)) AT TIME ZONE 'America/Sao_Paulo' $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(int), pg_temp.t(int, numeric) TO authenticated, anon, service_role;

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT pg_temp.id(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'f274-' || n || '@teste.invalid', now(), now(), now()
  FROM generate_series(1, 2) n;
-- a 200 está suspensa: só vencida, o cliente cancela (20261124003389, provado em plano-vencido-encerra-o-que-existe.sql)
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, timezone, suspensa_em) VALUES
  (ARRAY['barbearia'], pg_temp.id(100), pg_temp.id(1), 'Sofia F274', 'verif-f274', 'active', 'America/Sao_Paulo', NULL),
  (ARRAY['barbearia'], pg_temp.id(200), pg_temp.id(2), 'Sofia suspensa', 'verif-f274b', 'active', 'America/Sao_Paulo', now());
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
SELECT pg_temp.id(s), d, '08:00', '20:00', false
  FROM unnest(ARRAY[100, 200]) s, generate_series(0, 6) d
ON CONFLICT (shop_id, weekday)
  DO UPDATE SET opens_at = '08:00', closes_at = '20:00', closed = false, break_start = NULL, break_end = NULL;
INSERT INTO public.barber_cancellation_policies
  (shop_id, free_window_hours, partial_window_hours, partial_percent, no_show_percent, enabled)
VALUES (pg_temp.id(100), 24, 2, 50, 100, true);

SET LOCAL session_replication_role = replica;
INSERT INTO public.professionals (id, shop_id, name) VALUES
  (pg_temp.id(101), pg_temp.id(100), 'Mateo'), (pg_temp.id(201), pg_temp.id(200), 'Bia');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES
  (pg_temp.id(103), pg_temp.id(100), 'Corte', 50, 30), (pg_temp.id(203), pg_temp.id(200), 'Escova', 60, 30);
INSERT INTO public.clients (id, shop_id, name, phone) VALUES
  (pg_temp.id(1001), pg_temp.id(100), 'Ana Souza', '61999990001'),
  -- mesmo nome, outro número
  (pg_temp.id(1002), pg_temp.id(100), 'Ana Souza', '61999990002'),
  -- um dígito de diferença no DDD
  (pg_temp.id(1003), pg_temp.id(100), 'Bia', '62999990001'),
  -- número de outro país cujos dígitos se parecem com um brasileiro
  (pg_temp.id(1004), pg_temp.id(100), 'Carl', '+1 (619) 999-90001'),
  -- o mesmo telefone noutra loja
  (pg_temp.id(2001), pg_temp.id(200), 'Ana Souza', '61999990001');
INSERT INTO public.appointments
  (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
SELECT pg_temp.id(3000 + n), pg_temp.id(s), pg_temp.id(s + 1), pg_temp.id(s + 3), pg_temp.id(f),
       i, i + interval '30 minutes', 'confirmed', 50
  FROM (VALUES
    (1, 100, 1001, pg_temp.t(5, 9)),                -- meu: cancela
    (2, 100, 1002, pg_temp.t(5, 10)),               -- homônima
    (3, 100, 1003, pg_temp.t(5, 11)),               -- número parecido
    (4, 100, 1004, pg_temp.t(5, 12)),               -- outro país
    (5, 100, 1001, now() + interval '5 hours'),     -- meu, dentro da janela com taxa
    (6, 100, 1001, pg_temp.t(6, 9)),                -- meu, pago online
    (7, 100, 1001, pg_temp.t(6, 11)),               -- meu: remarca
    (8, 200, 2001, pg_temp.t(5, 9)),                -- meu, noutra loja (sem plano)
    (9, 100, 1001, pg_temp.t(6, 13)),               -- meu, já atendido
    (10, 100, 1001, pg_temp.t(6, 14))               -- meu, marcado como falta
  ) v(n, s, f, i);
UPDATE public.appointments SET status = 'completed' WHERE id = pg_temp.id(3009);
UPDATE public.appointments SET status = 'no_show' WHERE id = pg_temp.id(3010);
SET LOCAL session_replication_role = origin;
INSERT INTO public.customer_payments (shop_id, appointment_id, amount_cents, method, provider, status)
VALUES (pg_temp.id(100), pg_temp.id(3006), 1000, 'PIX', 'WOOVI', 'PAID');

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $alheio$
DECLARE
  eu constant text := '5561999990001';
  caso record;
  r text;
BEGIN
  FOR caso IN SELECT * FROM (VALUES
    ('da homônima', eu, 3002),
    ('do número parecido', eu, 3003),
    ('de outro país', eu, 3004),
    ('de outra loja', eu, 3008),
    ('que não existe', eu, 3999),
    ('meu, pedido por outro número', '5561999990002', 3001),
    ('meu, pedido de fora do país', '16199999 0001', 3004),
    ('sem o 55', '61999990001', 3001),
    ('sem telefone', '', 3001)
  ) v(nome, telefone, n) LOOP
    r := public.brizu_whatsapp_cancelar(pg_temp.id(100), caso.telefone, pg_temp.id(caso.n));
    IF r <> 'nao_encontrado' THEN
      RAISE EXCEPTION 'FALHOU: cancelar % respondeu %', caso.nome, r;
    END IF;
    r := public.brizu_whatsapp_remarcar(pg_temp.id(100), caso.telefone, pg_temp.id(caso.n), pg_temp.t(9, 9));
    IF r <> 'nao_encontrado' THEN
      RAISE EXCEPTION 'FALHOU: remarcar % respondeu %', caso.nome, r;
    END IF;
  END LOOP;
END $alheio$;
RESET ROLE;

DO $intacto$
BEGIN
  IF EXISTS (SELECT 1 FROM public.appointments
              WHERE shop_id IN (pg_temp.id(100), pg_temp.id(200)) AND status <> 'confirmed'
                AND id NOT IN (pg_temp.id(3009), pg_temp.id(3010)))
     OR EXISTS (SELECT 1 FROM public.appointments
                 WHERE id = pg_temp.id(3004) AND starts_at <> pg_temp.t(5, 12)) THEN
    RAISE EXCEPTION 'FALHOU: um horário alheio mudou';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_links_do_horario l
              JOIN public.appointments a ON a.id = l.appointment_id
             WHERE a.shop_id IN (pg_temp.id(100), pg_temp.id(200))) THEN
    RAISE EXCEPTION 'FALHOU: nasceu código para horário alheio';
  END IF;
END $intacto$;

SET LOCAL ROLE service_role;
DO $meu$
DECLARE
  eu constant text := '5561999990001';
  r text;
BEGIN
  r := public.brizu_whatsapp_cancelar(pg_temp.id(100), eu, pg_temp.id(3005));
  IF r <> 'janela' THEN RAISE EXCEPTION 'FALHOU: dentro da janela = %', r; END IF;
  r := public.brizu_whatsapp_remarcar(pg_temp.id(100), eu, pg_temp.id(3006), pg_temp.t(9, 9));
  IF r <> 'pago_online' THEN RAISE EXCEPTION 'FALHOU: pago online = %', r; END IF;
  FOR i IN 3009..3010 LOOP
    IF public.brizu_whatsapp_cancelar(pg_temp.id(100), eu, pg_temp.id(i)) <> 'already_closed'
       OR public.brizu_whatsapp_remarcar(pg_temp.id(100), eu, pg_temp.id(i), pg_temp.t(9, 14))
          <> 'already_closed' THEN
      RAISE EXCEPTION 'FALHOU: mexeu em atendimento encerrado (%)', i;
    END IF;
  END LOOP;
  r := public.brizu_whatsapp_cancelar(pg_temp.id(200), eu, pg_temp.id(3008));
  IF r <> 'loja_indisponivel' THEN RAISE EXCEPTION 'FALHOU: suspenso = %', r; END IF;
  r := public.brizu_whatsapp_remarcar(pg_temp.id(100), eu, pg_temp.id(3007), pg_temp.t(9, 6));
  IF r <> 'outside_business_hours' THEN RAISE EXCEPTION 'FALHOU: fora do expediente = %', r; END IF;
  r := public.brizu_whatsapp_remarcar(pg_temp.id(100), eu, pg_temp.id(3007), pg_temp.t(9, 9));
  IF r <> 'remarcado' THEN RAISE EXCEPTION 'FALHOU: remarcar o meu = %', r; END IF;
  r := public.brizu_whatsapp_cancelar(pg_temp.id(100), eu, pg_temp.id(3001), '  fiquei doente  ');
  IF r <> 'cancelado' THEN RAISE EXCEPTION 'FALHOU: cancelar o meu = %', r; END IF;
  r := public.brizu_whatsapp_cancelar(pg_temp.id(100), eu, pg_temp.id(3001));
  IF r <> 'ja_cancelado' THEN RAISE EXCEPTION 'FALHOU: cancelar de novo = %', r; END IF;
  r := public.brizu_whatsapp_remarcar(pg_temp.id(100), eu, pg_temp.id(3001), pg_temp.t(9, 10));
  IF r <> 'already_closed' THEN RAISE EXCEPTION 'FALHOU: remarcar cancelado = %', r; END IF;
END $meu$;
RESET ROLE;

DO $gravado$
BEGIN
  IF (SELECT (status::text, cancellation_reason, notes)
        FROM public.appointments WHERE id = pg_temp.id(3001))
     IS DISTINCT FROM ('canceled'::text, 'cliente_whatsapp'::text,
                       E'\n[cancel] Sofia: fiquei doente'::text) THEN
    RAISE EXCEPTION 'FALHOU: registro do cancelamento';
  END IF;
  IF (SELECT starts_at FROM public.appointments WHERE id = pg_temp.id(3007)) <> pg_temp.t(9, 9) THEN
    RAISE EXCEPTION 'FALHOU: não remarcou';
  END IF;
END $gravado$;

-- pela API, só o servidor
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(1))::text, true);
DO $logado$
DECLARE chamada text;
BEGIN
  FOREACH chamada IN ARRAY ARRAY[
    'SELECT public.brizu_whatsapp_cancelar(pg_temp.id(100), ''5561999990002'', pg_temp.id(3002))',
    'SELECT public.brizu_whatsapp_remarcar(pg_temp.id(100), ''5561999990002'', pg_temp.id(3002), pg_temp.t(9, 9))',
    'SELECT private.brizu_whatsapp_abrir(pg_temp.id(100), ''5561999990002'', pg_temp.id(3002))'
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
    PERFORM public.brizu_whatsapp_cancelar(pg_temp.id(100), '5561999990002', pg_temp.id(3002));
    RAISE EXCEPTION 'FALHOU: anônimo cancelou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $anonimo$;
RESET ROLE;

SELECT 'OK: pelo WhatsApp só o próprio horário';
ROLLBACK;
