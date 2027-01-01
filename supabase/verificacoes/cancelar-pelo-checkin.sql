-- 20261124003105: cancelar pelo QR do check-in segue a MESMA regra do link do
-- /horario (achado ALTO C da pré-homologação). Os três caminhos do cliente:
--   QR      public.brizu_cancelar_pelo_checkin (service_role)
--   /horario public.brizu_link_cancelar (service_role)
--   /app    public.cancel_appointment pelo cliente logado: mostra a taxa e deixa
--           cancelar dentro da janela (comportamento de produto de hoje, fixado)
BEGIN;
SET LOCAL statement_timeout = '60s';

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'só roda no banco local';
  END IF;
END $guarda$;

CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS
  $f$ SELECT ('00000000-0000-4000-c105-' || lpad(n::text, 12, '0'))::uuid $f$;
-- token do QR do caso n (64 caracteres, como o gatilho gera)
CREATE FUNCTION pg_temp.qr(n int) RETURNS text LANGUAGE sql IMMUTABLE AS
  $f$ SELECT encode(sha256(convert_to('qr-' || n, 'UTF8')), 'hex') $f$;
-- hash do link do /horario do caso n
CREATE FUNCTION pg_temp.h(n int) RETURNS text LANGUAGE sql IMMUTABLE AS
  $f$ SELECT encode(sha256(convert_to('link-' || n, 'UTF8')), 'hex') $f$;
CREATE FUNCTION pg_temp.status(n int) RETURNS text LANGUAGE sql STABLE AS
  $f$ SELECT status::text FROM public.appointments WHERE id = pg_temp.id(3000 + n) $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(int), pg_temp.qr(int), pg_temp.h(int), pg_temp.status(int)
  TO authenticated, anon, service_role;

-- privilégios: só o servidor executa
DO $acl$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_cancelar_pelo_checkin(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_cancelar_pelo_checkin(text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_cancelar_pelo_checkin(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FALHOU: brizu_cancelar_pelo_checkin com privilégio errado';
  END IF;
  IF NOT (SELECT prosecdef FROM pg_proc
           WHERE oid = 'public.brizu_cancelar_pelo_checkin(text)'::regprocedure) THEN
    RAISE EXCEPTION 'FALHOU: brizu_cancelar_pelo_checkin não é SECURITY DEFINER';
  END IF;
END $acl$;

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT pg_temp.id(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'qr-' || n || '@teste.invalid', now(), now(), now()
  FROM generate_series(1, 2) n;
-- 1 = dona, 2 = cliente com conta
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, timezone) VALUES
  (ARRAY['barbearia'], pg_temp.id(100), pg_temp.id(1), 'QR A', 'verif-qr-a', 'active', 'America/Sao_Paulo');
INSERT INTO public.barber_cancellation_policies
  (shop_id, free_window_hours, partial_window_hours, partial_percent, no_show_percent, enabled)
VALUES (pg_temp.id(100), 24, 2, 50, 100, true);

SET LOCAL session_replication_role = replica;
INSERT INTO public.professionals (id, shop_id, name) VALUES (pg_temp.id(101), pg_temp.id(100), 'Mateo');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes)
VALUES (pg_temp.id(103), pg_temp.id(100), 'Corte', 50, 30);
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id)
VALUES (pg_temp.id(1000), pg_temp.id(100), 'Cliente QR', '61970000001', pg_temp.id(2));

-- horário n começa em _horas (+ n horas, para não sobrepor), com o token do QR n
CREATE FUNCTION pg_temp.horario(_n int, _horas numeric,
  _status public.appointment_status DEFAULT 'confirmed') RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.appointments
    (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price,
     check_in_token)
  SELECT pg_temp.id(3000 + _n), pg_temp.id(100), pg_temp.id(101), pg_temp.id(103),
         pg_temp.id(1000), t, t + interval '30 minutes', _status, 50, pg_temp.qr(_n)
    FROM (SELECT now() + make_interval(secs => (_horas * 3600 + _n * 3600)::double precision) AS t) x;
$f$;
SELECT pg_temp.horario(1, 72);             -- QR fora da janela: cancela
SELECT pg_temp.horario(2, 2);              -- QR dentro da janela com taxa
SELECT pg_temp.horario(3, 72);             -- QR pago online
SELECT pg_temp.horario(4, -4.2);           -- QR em andamento
SELECT pg_temp.horario(5, 72, 'canceled'); -- QR já cancelado
SELECT pg_temp.horario(6, -30, 'completed'); -- QR concluído
SELECT pg_temp.horario(7, 72, 'pending');  -- QR pendente fora da janela: cancela
SELECT pg_temp.horario(8, 72);             -- QR pago no balcão: cancela
SELECT pg_temp.horario(11, 2);             -- /horario dentro da janela
SELECT pg_temp.horario(12, 72);            -- /horario fora da janela
SELECT pg_temp.horario(21, 2);             -- /app dentro da janela
SET LOCAL session_replication_role = origin;

INSERT INTO public.customer_payments (shop_id, appointment_id, amount_cents, method, provider, status)
VALUES (pg_temp.id(100), pg_temp.id(3003), 1000, 'PIX', 'WOOVI', 'PAID'),
       (pg_temp.id(100), pg_temp.id(3008), 1000, 'LOCAL', 'LOCAL', 'PAID');

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $links$
BEGIN
  PERFORM public.brizu_criar_link_do_horario(pg_temp.id(3001), pg_temp.h(1));
  PERFORM public.brizu_criar_link_do_horario(pg_temp.id(3011), pg_temp.h(11));
  PERFORM public.brizu_criar_link_do_horario(pg_temp.id(3012), pg_temp.h(12));
END $links$;

DO $qr$
DECLARE r text;
BEGIN
  -- recusas: o mesmo motivo que o /horario daria ao mesmo horário
  IF public.brizu_cancelar_pelo_checkin(pg_temp.qr(2)) IS DISTINCT FROM 'janela'
     OR public.brizu_cancelar_pelo_checkin(pg_temp.qr(3)) IS DISTINCT FROM 'pago_online'
     OR public.brizu_cancelar_pelo_checkin(pg_temp.qr(4)) IS DISTINCT FROM 'iniciado' THEN
    RAISE EXCEPTION 'FALHOU: QR recusa = %, %, %',
      public.brizu_cancelar_pelo_checkin(pg_temp.qr(2)),
      public.brizu_cancelar_pelo_checkin(pg_temp.qr(3)),
      public.brizu_cancelar_pelo_checkin(pg_temp.qr(4));
  END IF;
  IF (pg_temp.status(2), pg_temp.status(3), pg_temp.status(4))
     IS DISTINCT FROM ('confirmed'::text, 'confirmed'::text, 'confirmed'::text) THEN
    RAISE EXCEPTION 'FALHOU: horário recusado pelo QR mudou de status';
  END IF;
  -- token errado, curto, nulo, já cancelado, concluído: nada muda
  IF public.brizu_cancelar_pelo_checkin(pg_temp.qr(99)) IS DISTINCT FROM 'invalido'
     OR public.brizu_cancelar_pelo_checkin('curto') IS DISTINCT FROM 'invalido'
     OR public.brizu_cancelar_pelo_checkin(repeat('a', 65)) IS DISTINCT FROM 'invalido'
     OR public.brizu_cancelar_pelo_checkin(NULL) IS DISTINCT FROM 'invalido'
     OR public.brizu_cancelar_pelo_checkin(pg_temp.qr(5)) IS DISTINCT FROM 'ja_cancelado'
     OR public.brizu_cancelar_pelo_checkin(pg_temp.qr(6)) IS DISTINCT FROM 'encerrado' THEN
    RAISE EXCEPTION 'FALHOU: QR inválido/encerrado';
  END IF;
  IF pg_temp.status(6) <> 'completed' THEN
    RAISE EXCEPTION 'FALHOU: concluído mudou';
  END IF;

  -- fora da janela: cancela, marca o canal e deixa a nota (a revogação do link
  -- do /horario é conferida adiante, pelo dono do banco)
  r := public.brizu_cancelar_pelo_checkin(pg_temp.qr(1));
  IF r IS DISTINCT FROM 'cancelado' OR pg_temp.status(1) <> 'canceled' THEN
    RAISE EXCEPTION 'FALHOU: QR fora da janela = %, status %', r, pg_temp.status(1);
  END IF;
  IF (SELECT cancellation_reason FROM public.appointments WHERE id = pg_temp.id(3001))
     IS DISTINCT FROM 'cliente_link'
     OR (SELECT notes FROM public.appointments WHERE id = pg_temp.id(3001)) !~ 'link do agendamento' THEN
    RAISE EXCEPTION 'FALHOU: canal ou nota do cancelamento pelo QR';
  END IF;
  IF public.brizu_cancelar_pelo_checkin(pg_temp.qr(1)) IS DISTINCT FROM 'ja_cancelado' THEN
    RAISE EXCEPTION 'FALHOU: segundo toque no QR';
  END IF;
  IF public.brizu_cancelar_pelo_checkin(pg_temp.qr(7)) IS DISTINCT FROM 'cancelado'
     OR public.brizu_cancelar_pelo_checkin(pg_temp.qr(8)) IS DISTINCT FROM 'cancelado' THEN
    RAISE EXCEPTION 'FALHOU: pendente ou pago no balcão não cancelou pelo QR';
  END IF;
END $qr$;

DO $horario$
DECLARE r text;
BEGIN
  -- /horario: a mesma recusa na janela, cancela fora dela
  IF public.brizu_link_cancelar(pg_temp.h(11)) IS DISTINCT FROM 'janela'
     OR pg_temp.status(11) <> 'confirmed' THEN
    RAISE EXCEPTION 'FALHOU: /horario cancelou dentro da janela';
  END IF;
  -- o resultado antes de ler o status (STABLE lê o retrato do início do comando)
  r := public.brizu_link_cancelar(pg_temp.h(12));
  IF r IS DISTINCT FROM 'cancelado' OR pg_temp.status(12) <> 'canceled' THEN
    RAISE EXCEPTION 'FALHOU: /horario não cancelou fora da janela: %', r;
  END IF;
END $horario$;
RESET ROLE;

-- uma regra só: para cada recusa, o QR devolve exatamente o motivo da regra do
-- /horario (a regra é privada; o dono do banco lê, com as claims do servidor)
DO $uma_regra$
BEGIN
  FOR i IN 2..4 LOOP
    IF public.brizu_cancelar_pelo_checkin(pg_temp.qr(i))
       IS DISTINCT FROM private.brizu_motivo_para_nao_cancelar(pg_temp.id(3000 + i)) THEN
      RAISE EXCEPTION 'FALHOU: QR e regra do /horario divergem no caso %', i;
    END IF;
  END LOOP;
  -- o cancelamento pelo QR revogou o link do /horario do mesmo horário
  IF EXISTS (SELECT 1 FROM private.brizu_links_do_horario
              WHERE appointment_id = pg_temp.id(3001) AND revogado_em IS NULL) THEN
    RAISE EXCEPTION 'FALHOU: link do /horario seguiu valendo depois do QR';
  END IF;
END $uma_regra$;

-- /app: o cliente logado vê a taxa e pode cancelar dentro da janela
SELECT set_config('request.jwt.claims',
  json_build_object('sub', pg_temp.id(2), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $app$
DECLARE p record; c record;
BEGIN
  SELECT * INTO p FROM public.politica_de_cancelamento_do_agendamento(pg_temp.id(3021));
  IF NOT coalesce(p.cobra, false) OR p.percentual <> 50 THEN
    RAISE EXCEPTION 'FALHOU: /app não mostra a taxa da janela: %', row_to_json(p);
  END IF;
  SELECT * INTO c FROM public.cancel_appointment(pg_temp.id(3021), NULL);
  IF NOT coalesce(c.ok, false) OR pg_temp.status(21) <> 'canceled' THEN
    RAISE EXCEPTION 'FALHOU: /app não cancelou dentro da janela: %', row_to_json(c);
  END IF;
  -- o cliente não chega à função do QR
  BEGIN
    PERFORM public.brizu_cancelar_pelo_checkin(pg_temp.qr(2));
    RAISE EXCEPTION 'FALHOU: cliente logado executou a função do QR';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $app$;
RESET ROLE;

SELECT 'OK: cancelar pelo QR do check-in';
ROLLBACK;
