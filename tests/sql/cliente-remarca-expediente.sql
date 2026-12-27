-- Remarcação do cliente só dentro do expediente (migração 20261124002030).
-- Com o papel e o JWT do cliente dono (como o navegador chama):
--   * os casos de expediente abaixo (bloco "casos-expediente") são a MESMA
--     tabela que tests/unit/remarcar-expediente.test.ts confere contra o motor
--     de disponibilidade (a lista da tela): o teste da unidade lê este bloco e
--     falha se as duas cópias divergirem;
--   * expediente: sábado 09:00-18:00 com pausa 12:00-13:00; sexta 20:00-02:00
--     (passa da meia-noite); quinta 00:00-00:00 (24 h); quarta 10:00-10:00 (abertura igual ao
--     fechamento: SEM expediente, F20/3035); os outros dias fechados;
--   * feriado (bloqueio da loja no dia inteiro): 'blocked';
--   * a equipe move para um dia fechado só confirmando o aviso do expediente
--     (brizu_mover_atendimento, 20261124002370).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;

CREATE TEMP TABLE casos (dow int, inicio time, duracao int, aceita boolean) ON COMMIT DROP;
INSERT INTO casos (dow, inicio, duracao, aceita) VALUES
-- casos-expediente:inicio
  (6, '09:00', 60, true),
  (6, '08:45', 60, false),
  (6, '17:00', 60, true),
  (6, '17:15', 60, false),
  (6, '11:00', 60, true),
  (6, '11:30', 60, false),
  (6, '12:30', 30, false),
  (6, '13:00', 30, true),
  (6, '20:00', 60, false),
  (0, '10:00', 60, false),
  (5, '19:30', 60, false),
  (5, '23:30', 60, true),
  (6, '01:00', 60, true),
  (6, '01:30', 60, false),
  (1, '01:00', 30, false),
  -- F20 migração 3035: quarta 10:00:30 às 10:00:00 é SEM expediente em minutos, em qualquer hora
  (3, '10:00', 30, false),
  (3, '10:30', 30, false),
  (3, '00:30', 30, false),
  -- quinta 00:00 às 00:00 segue sendo as 24 horas do dia
  (4, '10:00', 30, true),
  (4, '00:30', 30, true),
  (4, '23:00', 60, true)
-- casos-expediente:fim
;

DO $$
DECLARE
  v_tz constant text := 'America/Sao_Paulo';
  v_dona constant uuid := gen_random_uuid();
  v_u1 constant uuid := gen_random_uuid();
  v_loja uuid; v_serv uuid; v_c1 uuid; v_prof uuid; v_ap uuid;
  v_base date := (now() AT TIME ZONE 'America/Sao_Paulo')::date + 14;
  v_seg date;          -- segunda-feira da semana dos casos
  v_dia date;
  v_ini timestamptz;
  v_origem timestamptz;
  c record;
  r record;
  j jsonb;
BEGIN
  v_seg := v_base + ((8 - extract(dow FROM v_base)::int) % 7);
  -- a montagem sem gatilhos (como os outros testes de agenda)
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-expediente-dona-' || v_dona || '@teste.invalid'),
    (v_u1, 'prova-expediente-u1-' || v_u1 || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova expediente', 'prova-expediente-' || replace(v_dona::text, '-', ''), v_tz)
  RETURNING id INTO v_loja;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60)
  RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja, 'Cliente 1', '11900000301', v_u1)
  RETURNING id INTO v_c1;
  -- a quarta (10:00 às 10:00) é uma linha ANTIGA inválida (a 3030 só recusa linha nova): o CHECK sai e volta NOT VALID
  ALTER TABLE public.business_hours DROP CONSTRAINT IF EXISTS business_hours_duracao_check;
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, break_start, break_end, closed)
  SELECT v_loja, d,
         CASE d WHEN 6 THEN '09:00'::time WHEN 5 THEN '20:00'::time WHEN 3 THEN '10:00:30'::time WHEN 4 THEN '00:00'::time END,
         CASE d WHEN 6 THEN '18:00'::time WHEN 5 THEN '02:00'::time WHEN 3 THEN '10:00'::time WHEN 4 THEN '00:00'::time END,
         CASE d WHEN 6 THEN '12:00'::time END,
         CASE d WHEN 6 THEN '13:00'::time END,
         d NOT IN (3, 4, 5, 6)
    FROM generate_series(0, 6) AS d;
  ALTER TABLE public.business_hours ADD CONSTRAINT business_hours_duracao_check
    CHECK (closed OR opens_at IS NULL OR closes_at IS NULL OR closes_at <> opens_at OR closes_at = TIME '00:00') NOT VALID;
  SET LOCAL session_replication_role = origin;

  -- ── a tabela de casos: um profissional e um agendamento por caso ─────────
  FOR c IN SELECT * FROM casos LOOP
    v_dia := v_seg + ((c.dow - 1 + 7) % 7);
    v_ini := (v_dia + c.inicio) AT TIME ZONE v_tz;
    -- origem: uma semana depois, 10:00 (o horário de origem não importa)
    v_origem := (v_seg + 7 + time '10:00') AT TIME ZONE v_tz;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prof ' || c.dow || ' ' || c.inicio, true)
    RETURNING id INTO v_prof;
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
    VALUES (v_loja, v_prof, v_serv, v_c1, v_origem, v_origem + make_interval(mins => c.duracao), 'confirmed', 80)
    RETURNING id INTO v_ap;
    SET LOCAL session_replication_role = origin;
    PERFORM pg_temp.como(v_u1);
    SELECT * INTO r FROM public.reschedule_appointment_authorized(v_ap, v_ini);
    RESET ROLE;
    IF c.aceita AND NOT r.ok THEN
      RAISE EXCEPTION 'FALHOU: dia % às % (% min) deveria ser aceito, veio %', c.dow, c.inicio, c.duracao, r.error;
    END IF;
    IF NOT c.aceita AND (r.ok OR r.error IS DISTINCT FROM 'outside_business_hours') THEN
      RAISE EXCEPTION 'FALHOU: dia % às % (% min) deveria dar outside_business_hours, veio %',
        c.dow, c.inicio, c.duracao, coalesce(r.error, 'ok');
    END IF;
    IF (SELECT starts_at FROM public.appointments WHERE id = v_ap) <> (CASE WHEN c.aceita THEN v_ini ELSE v_origem END) THEN
      RAISE EXCEPTION 'FALHOU: dia % às %: o horário gravado não confere', c.dow, c.inicio;
    END IF;
  END LOOP;

  -- ── feriado: bloqueio da loja no sábado inteiro da semana seguinte ───────
  v_dia := v_seg + 12;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title)
  VALUES (v_loja, NULL, v_dia::timestamp AT TIME ZONE v_tz, (v_dia + 1)::timestamp AT TIME ZONE v_tz, 'Feriado');
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prof feriado', true)
  RETURNING id INTO v_prof;
  v_origem := (v_seg + 21 + time '10:00') AT TIME ZONE v_tz;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_origem, v_origem + interval '1 hour', 'confirmed', 80)
  RETURNING id INTO v_ap;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(v_u1);
  SELECT * INTO r FROM public.reschedule_appointment_authorized(v_ap, (v_dia + time '09:00') AT TIME ZONE v_tz);
  RESET ROLE;
  IF r.ok OR r.error IS DISTINCT FROM 'blocked' THEN
    RAISE EXCEPTION 'FALHOU: sábado de feriado deveria dar blocked, veio %', coalesce(r.error, 'ok');
  END IF;

  -- ── a equipe continua livre: a dona move para domingo (fechado) ──────────
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Dona', v_dona, true)
  RETURNING id INTO v_prof;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_origem, v_origem + interval '1 hour', 'confirmed', 80)
  RETURNING id INTO v_ap;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(v_dona);
  -- sem confirmar, o aviso do expediente (20261124002370, decisão E2)
  j := public.brizu_mover_atendimento(v_ap, v_prof, (v_seg + 6 + time '10:00') AT TIME ZONE v_tz);
  IF coalesce((j ->> 'ok')::boolean, false) OR j ->> 'code' IS DISTINCT FROM 'FORA_DO_EXPEDIENTE' THEN
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: sem confirmar, a dona deveria receber o aviso do expediente, veio %', j::text;
  END IF;
  -- confirmando o aviso, move (encaixe fora de hora)
  j := public.brizu_mover_atendimento(v_ap, v_prof, (v_seg + 6 + time '10:00') AT TIME ZONE v_tz, false, true);
  RESET ROLE;
  IF NOT coalesce((j ->> 'ok')::boolean, false) THEN
    RAISE EXCEPTION 'FALHOU: confirmando, a dona deveria mover para fora do expediente, veio %', j::text;
  END IF;

  -- ── agenda externa (Google) ocupada no sábado 10:00: slot_taken, nada muda ─
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prof google', true)
  RETURNING id INTO v_prof;
  v_ini := (v_seg + 5 + time '10:00') AT TIME ZONE v_tz;
  INSERT INTO public.calendar_busy_blocks (professional_id, start_time, end_time)
  VALUES (v_prof, v_ini + interval '30 minutes', v_ini + interval '90 minutes');
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_origem, v_origem + interval '1 hour', 'confirmed', 80)
  RETURNING id INTO v_ap;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(v_u1);
  SELECT * INTO r FROM public.reschedule_appointment_authorized(v_ap, v_ini);
  RESET ROLE;
  IF r.ok OR r.error IS DISTINCT FROM 'slot_taken' THEN
    RAISE EXCEPTION 'FALHOU: horário ocupado na agenda externa deveria dar slot_taken, veio %', coalesce(r.error, 'ok');
  END IF;
  IF (SELECT starts_at FROM public.appointments WHERE id = v_ap) <> v_origem
     OR EXISTS (SELECT 1 FROM public.appointment_status_history WHERE appointment_id = v_ap AND evento = 'horario') THEN
    RAISE EXCEPTION 'FALHOU: a recusa pela agenda externa não pode mudar nada';
  END IF;
  -- encostado (termina quando a agenda externa começa): aceito
  PERFORM pg_temp.como(v_u1);
  SELECT * INTO r FROM public.reschedule_appointment_authorized(v_ap, v_ini - interval '30 minutes');
  RESET ROLE;
  IF NOT r.ok THEN
    RAISE EXCEPTION 'FALHOU: horário que só encosta na agenda externa deveria ser aceito, veio %', r.error;
  END IF;

  -- ── mesmo horário fora do expediente (a loja marcou num dia fechado): o
  -- cliente que manda o mesmo início também recebe outside_business_hours ──
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prof mesmo', true)
  RETURNING id INTO v_prof;
  v_ini := (v_seg + 6 + time '10:00') AT TIME ZONE v_tz;   -- domingo, fechado
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_ini, v_ini + interval '1 hour', 'confirmed', 80)
  RETURNING id INTO v_ap;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(v_u1);
  SELECT * INTO r FROM public.reschedule_appointment_authorized(v_ap, v_ini);
  RESET ROLE;
  IF r.ok OR r.error IS DISTINCT FROM 'outside_business_hours' THEN
    RAISE EXCEPTION 'FALHOU: mesmo horário fora do expediente deveria dar outside_business_hours, veio %', coalesce(r.error, 'ok');
  END IF;

  -- ── loja sem expediente nenhum: fechada para o cliente (o motor também não
  -- lista nada: business_hours_not_configured) ──────────────────────────────
  DELETE FROM public.business_hours WHERE shop_id = v_loja;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prof sem expediente', true)
  RETURNING id INTO v_prof;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_origem, v_origem + interval '1 hour', 'confirmed', 80)
  RETURNING id INTO v_ap;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(v_u1);
  SELECT * INTO r FROM public.reschedule_appointment_authorized(v_ap, (v_seg + 5 + time '09:00') AT TIME ZONE v_tz);
  RESET ROLE;
  IF r.ok OR r.error IS DISTINCT FROM 'outside_business_hours' THEN
    RAISE EXCEPTION 'FALHOU: loja sem expediente deveria dar outside_business_hours, veio %', coalesce(r.error, 'ok');
  END IF;

  -- (fuso inválido não é testável: a restrição shops_timezone_unico_chk não
  -- deixa gravar; a função recusa mesmo assim, por defesa)

  RAISE NOTICE 'OK: remarcação do cliente só no expediente';
END;
$$;

ROLLBACK;
