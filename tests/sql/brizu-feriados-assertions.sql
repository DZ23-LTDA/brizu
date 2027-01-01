-- Teste da migração 20261124000800_brizu_feriados num Supabase local já migrado.
-- Tudo dentro de uma transação que é desfeita no fim (não deixa dado).
-- Rodar: docker exec -i brizu-supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/sql/brizu-feriados-assertions.sql
BEGIN;

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES
  ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'dona-feriado@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000000f2', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'outra@teste.invalid', now(), now(), now());

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-0000000000f1","role":"authenticated"}', true);
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000f1', true);

DO $teste$
DECLARE
  loja uuid;
  -- o próximo feriado nacional (a partir de depois de amanhã)
  dia date := (SELECT min(x.d) FROM (SELECT public.brizu_feriados_nacionais(y) AS d FROM generate_series(extract(year FROM now())::int, extract(year FROM now())::int + 1) AS y) AS x WHERE x.d > (now() AT TIME ZONE 'America/Sao_Paulo')::date + 1);
  ini timestamptz := (dia::text || ' 00:00 America/Sao_Paulo')::timestamptz;
  fim timestamptz := ((dia + 1)::text || ' 00:00 America/Sao_Paulo')::timestamptz;
  marca text := 'feriado_nacional:' || dia::text;
  -- um dia garantidamente comum (não feriado nacional) perto do feriado.
  -- dia+1 pode ser feriado quando há feriados consecutivos (ex.: Carnaval
  -- segunda/terça), então pegamos o primeiro dia não-feriado em dia+1..dia+20.
  comum date := (
    SELECT g::date
    FROM generate_series(dia + 1, dia + 20, interval '1 day') AS g
    WHERE NOT EXISTS (
      SELECT 1
      FROM generate_series(extract(year FROM dia)::int, extract(year FROM dia)::int + 1) AS y,
           LATERAL public.brizu_feriados_nacionais(y) AS h
      WHERE h = g::date
    )
    ORDER BY g
    LIMIT 1);
  ini_comum timestamptz := (comum::text || ' 00:00 America/Sao_Paulo')::timestamptz;
  fim_comum timestamptz := ((comum + 1)::text || ' 00:00 America/Sao_Paulo')::timestamptz;
  itens jsonb;
  n integer;
BEGIN
  loja := public.brizu_criar_empresa('Studio Feriado', 'studio-feriado-teste', ARRAY['salao']);
  itens := jsonb_build_array(jsonb_build_object(
    'reason', marca, 'title', 'Feriado: Teste', 'starts_at', ini, 'ends_at', fim));

  -- fechar cria um bloqueio da loja inteira; repetir não duplica
  n := public.brizu_definir_feriados_fechados(loja, true, itens);
  IF n <> 1 THEN RAISE EXCEPTION 'fechar deveria criar 1, criou %', n; END IF;
  n := public.brizu_definir_feriados_fechados(loja, true, itens);
  IF n <> 0 THEN RAISE EXCEPTION 'fechar de novo deveria criar 0, criou %', n; END IF;
  IF (SELECT count(*) FROM public.barber_schedule_blocks
       WHERE shop_id = loja AND professional_id IS NULL AND reason = marca) <> 1 THEN
    RAISE EXCEPTION 'bloqueio do feriado não ficou único';
  END IF;

  -- lote com um item inválido não grava nada (atômico)
  BEGIN
    PERFORM public.brizu_definir_feriados_fechados(loja, true, jsonb_build_array(
      jsonb_build_object('reason', 'feriado_nacional:' || (dia + 1)::text, 'title', 'Ok',
        'starts_at', ini + interval '1 day', 'ends_at', fim + interval '1 day'),
      jsonb_build_object('reason', 'qualquer coisa', 'title', 'Ruim',
        'starts_at', ini, 'ends_at', fim)));
    RAISE EXCEPTION 'lote inválido foi aceito';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.barber_schedule_blocks
              WHERE shop_id = loja AND reason = 'feriado_nacional:' || (dia + 1)::text) THEN
    RAISE EXCEPTION 'lote inválido deixou estado parcial';
  END IF;

  -- bloqueio de mais de um dia é recusado
  BEGIN
    PERFORM public.brizu_definir_feriados_fechados(loja, true, jsonb_build_array(
      jsonb_build_object('reason', marca, 'title', 'Longo',
        'starts_at', ini, 'ends_at', ini + interval '3 days')));
    RAISE EXCEPTION 'bloqueio longo foi aceito';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  -- intervalo que não é o dia local da marca, data passada e ano fora da faixa: recusados
  BEGIN
    PERFORM public.brizu_definir_feriados_fechados(loja, true, jsonb_build_array(
      jsonb_build_object('reason', marca, 'title', 'Dia errado',
        'starts_at', ini + interval '1 day', 'ends_at', fim + interval '1 day')));
    RAISE EXCEPTION 'intervalo de outro dia foi aceito';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  -- dia comum (não feriado) no futuro, com intervalo certo: recusado
  BEGIN
    PERFORM public.brizu_definir_feriados_fechados(loja, true, jsonb_build_array(
      jsonb_build_object('reason', 'feriado_nacional:' || comum::text, 'title', 'Dia comum',
        'starts_at', ini_comum, 'ends_at', fim_comum)));
    RAISE EXCEPTION 'dia comum foi aceito como feriado';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.brizu_definir_feriados_fechados(loja, true, jsonb_build_array(
      jsonb_build_object('reason', 'feriado_nacional:' || (dia - 20)::text, 'title', 'Passado',
        'starts_at', ini - interval '20 days', 'ends_at', fim - interval '20 days')));
    RAISE EXCEPTION 'data passada foi aceita';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.brizu_definir_feriados_fechados(loja, false, jsonb_build_array(
      jsonb_build_object('reason', 'feriado_nacional:2099-12-25')));
    RAISE EXCEPTION 'ano distante foi aceito';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.brizu_definir_feriados_fechados(loja, false, jsonb_build_array(
      jsonb_build_object('reason', 'feriado_nacional:2026-02-30')));
    RAISE EXCEPTION 'data inexistente foi aceita';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  PERFORM set_config('brizu_teste.loja', loja::text, true);
  PERFORM set_config('brizu_teste.ini', ini::text, true);
END;
$teste$;

-- agendamento de teste montado como superusuário (cliente não insere direto)
RESET ROLE;
DO $teste$
DECLARE
  loja uuid := current_setting('brizu_teste.loja')::uuid;
  ini timestamptz := current_setting('brizu_teste.ini')::timestamptz;
  prof uuid;
  svc uuid;
  ag uuid;
BEGIN
  INSERT INTO public.professionals (shop_id, name) VALUES (loja, 'Ana') RETURNING id INTO prof;
  INSERT INTO public.services (shop_id, name, duration_minutes) VALUES (loja, 'Corte', 30)
    RETURNING id INTO svc;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at, status)
    VALUES (loja, prof, svc, ini + interval '2 days 10 hours', ini + interval '2 days 10:30', 'confirmed')
    RETURNING id INTO ag;
  PERFORM set_config('brizu_teste.prof', prof::text, true);
  PERFORM set_config('brizu_teste.ag', ag::text, true);
END;
$teste$;
-- remarcação: os dois RPCs só são executáveis pelo backend (service_role), como Sofia e servidor usam
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

DO $teste$
DECLARE
  loja uuid := current_setting('brizu_teste.loja')::uuid;
  ini timestamptz := current_setting('brizu_teste.ini')::timestamptz;
  prof uuid := current_setting('brizu_teste.prof')::uuid;
  ag uuid := current_setting('brizu_teste.ag')::uuid;
  res record;
BEGIN
  -- remarcar para o feriado fechado é recusado (os dois RPCs)
  SELECT * INTO res FROM public.reschedule_appointment(ag, ini + interval '10 hours', ini + interval '10:30');
  IF res.ok OR res.error <> 'blocked' THEN
    RAISE EXCEPTION 'reschedule_appointment aceitou feriado: % %', res.ok, res.error;
  END IF;
  SELECT * INTO res FROM public.reschedule_appointment_safe(ag, prof, ini + interval '10 hours', ini + interval '10:30');
  IF res.ok OR res.error <> 'blocked' THEN
    RAISE EXCEPTION 'reschedule_appointment_safe aceitou feriado: % %', res.ok, res.error;
  END IF;
  -- fora do feriado continua funcionando
  SELECT * INTO res FROM public.reschedule_appointment(ag, ini + interval '3 days 10 hours', ini + interval '3 days 10:30');
  IF NOT res.ok THEN RAISE EXCEPTION 'remarcação comum falhou: %', res.error; END IF;
END;
$teste$;

-- reabrir (como a dona) apaga o bloqueio, e a remarcação volta a valer
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-0000000000f1","role":"authenticated"}', true);
DO $teste$
DECLARE
  ini timestamptz := current_setting('brizu_teste.ini')::timestamptz;
  marca text := 'feriado_nacional:' || (ini AT TIME ZONE 'America/Sao_Paulo')::date::text;
  n integer;
BEGIN
  n := public.brizu_definir_feriados_fechados(current_setting('brizu_teste.loja')::uuid, false,
    jsonb_build_array(jsonb_build_object('reason', marca)));
  IF n <> 1 THEN RAISE EXCEPTION 'reabrir deveria apagar 1, apagou %', n; END IF;
END;
$teste$;
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $teste$
DECLARE
  ini timestamptz := current_setting('brizu_teste.ini')::timestamptz;
  res record;
BEGIN
  SELECT * INTO res FROM public.reschedule_appointment(current_setting('brizu_teste.ag')::uuid,
    ini + interval '10 hours', ini + interval '10:30');
  IF NOT res.ok THEN RAISE EXCEPTION 'remarcação após reabrir falhou: %', res.error; END IF;
END;
$teste$;
SET LOCAL ROLE authenticated;

-- quem não é dona/dono da loja não mexe nos feriados
SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-0000000000f2","role":"authenticated"}', true);
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000f2', true);
DO $teste$
BEGIN
  PERFORM public.brizu_definir_feriados_fechados(current_setting('brizu_teste.loja')::uuid, false,
    jsonb_build_array(jsonb_build_object('reason', 'feriado_nacional:2099-12-25')));
  RAISE EXCEPTION 'estranha conseguiu mexer nos feriados';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END;
$teste$;

DO $teste$
BEGIN
  IF (SELECT string_agg(d::text, ',' ORDER BY d) FROM public.brizu_feriados_nacionais(2026) AS d)
     IS DISTINCT FROM '2026-01-01,2026-02-16,2026-02-17,2026-04-03,2026-04-05,2026-04-21,2026-05-01,2026-06-04,2026-09-07,2026-10-12,2026-11-02,2026-11-15,2026-11-20,2026-12-25' THEN
    RAISE EXCEPTION 'feriados de 2026 diferentes da BrasilAPI';
  END IF;
  IF (SELECT string_agg(d::text, ',' ORDER BY d) FROM public.brizu_feriados_nacionais(2027) AS d)
     IS DISTINCT FROM '2027-01-01,2027-02-08,2027-02-09,2027-03-26,2027-03-28,2027-04-21,2027-05-01,2027-05-27,2027-09-07,2027-10-12,2027-11-02,2027-11-15,2027-11-20,2027-12-25' THEN
    RAISE EXCEPTION 'feriados de 2027 diferentes da BrasilAPI';
  END IF;
END;
$teste$;

SELECT 'ok: feriados' AS resultado;
ROLLBACK;
