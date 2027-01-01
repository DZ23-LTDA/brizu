-- F20, migração 20261124003035: private.brizu_no_expediente (a regra do painel, do pacote, do mover, do trocar
-- profissional e da Sofia) trata o dia aberto com abertura IGUAL ao fechamento (em minutos; fora 00:00 às 00:00)
-- como SEM expediente, e segue aceitando 00:00 às 00:00 (24 h) e o expediente que passa da meia-noite.
-- A remarcação pelo cliente (private.brizu_remarcar_nucleo) tem a mesma prova em cliente-remarca-expediente.sql.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_tz constant text := 'America/Sao_Paulo';
  v_dona constant uuid := gen_random_uuid();
  v_loja uuid;
  v_seg date := date '2026-07-06';  -- segunda-feira (São Paulo, sem horário de verão: -03:00)
  c record;
  v_ini timestamptz;
  v_ok boolean;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_dona, 'prova-duracao-zero-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova duracao zero', 'prova-duracao-zero-' || replace(v_dona::text, '-', ''), v_tz)
  RETURNING id INTO v_loja;
  -- a quarta é uma linha ANTIGA inválida (a 3030 só recusa linha nova): o CHECK sai e volta NOT VALID
  ALTER TABLE public.business_hours DROP CONSTRAINT IF EXISTS business_hours_duracao_check;
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed) VALUES
    (v_loja, 3, '10:00:30', '10:00:00', false),   -- quarta: igual em minutos
    (v_loja, 4, '00:00',    '00:00',    false),   -- quinta: 24 h
    (v_loja, 5, '18:00',    '02:00',    false),   -- sexta: passa da meia-noite
    (v_loja, 6, '09:00',    '18:00',    false);   -- sábado
  ALTER TABLE public.business_hours ADD CONSTRAINT business_hours_duracao_check
    CHECK (closed OR opens_at IS NULL OR closes_at IS NULL OR closes_at <> opens_at OR closes_at = TIME '00:00') NOT VALID;
  SET LOCAL session_replication_role = origin;

  FOR c IN SELECT * FROM (VALUES
    -- dow, início, duração (min), cabe?
    (3, '10:30', 30, false),   -- zero em minutos: sem expediente
    (3, '00:30', 30, false),
    (3, '23:00', 60, false),
    (4, '10:00', 30, true),    -- 24 h
    (4, '00:30', 30, true),
    (4, '23:00', 60, true),
    (5, '23:00', 60, true),    -- 18:00 às 02:00
    (6, '01:00', 60, true),    -- madrugada de sábado: ainda é o expediente de sexta
    (6, '02:30', 30, false),
    (6, '10:00', 60, true),
    (6, '19:00', 30, false)
  ) AS t(dow, inicio, duracao, cabe) LOOP
    v_ini := ((v_seg + ((c.dow - 1 + 7) % 7)) + c.inicio::time) AT TIME ZONE v_tz;
    v_ok := private.brizu_no_expediente(v_loja, v_ini, v_ini + make_interval(mins => c.duracao));
    IF v_ok IS DISTINCT FROM c.cabe THEN
      RAISE EXCEPTION 'FALHOU: dia % às % (% min): esperado %, veio %', c.dow, c.inicio, c.duracao, c.cabe, v_ok;
    END IF;
  END LOOP;
  RAISE NOTICE 'OK: duração zero no motor (brizu_no_expediente)';
END $$;

-- ===== a reserva PÚBLICA e a prontidão da loja (o resto das funções que DECIDEM expediente, achadas pela varredura do
-- catálogo): dz23_validate_public_booking, shop_ready_for_bookings e barber_onboarding_readiness. Usa a loja A da
-- semente do CI (todos os dias 08:00 às 20:00; um profissional e um serviço de 30 min) e desfaz tudo no ROLLBACK.
DO $$
DECLARE
  v_tz constant text := 'America/Sao_Paulo';
  v_loja uuid; v_dona uuid; v_prof uuid; v_serv uuid;
  v_amanha date := (now() AT TIME ZONE 'America/Sao_Paulo')::date + 1;
  v_dow int := extract(dow FROM ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 1))::int;
  v_as10 timestamptz; v_as12 timestamptz; v_as23 timestamptz;
  r record;
  v_faltando text[];
BEGIN
  SELECT s.id, s.owner_id INTO v_loja, v_dona FROM public.shops s WHERE s.slug = 'ci-semente-loja-a';
  IF v_loja IS NULL THEN RAISE EXCEPTION 'FALHOU: a semente do CI (ci-semente-loja-a) não está no banco'; END IF;
  SELECT ps.professional_id, ps.service_id INTO v_prof, v_serv FROM public.professional_services ps WHERE ps.shop_id = v_loja LIMIT 1;
  v_as10 := (v_amanha + time '10:00') AT TIME ZONE v_tz;
  v_as12 := (v_amanha + time '12:00') AT TIME ZONE v_tz;
  v_as23 := (v_amanha + time '23:00') AT TIME ZONE v_tz;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_dona, 'role', 'authenticated')::text, true);
  ALTER TABLE public.business_hours DROP CONSTRAINT IF EXISTS business_hours_duracao_check;

  -- (1) amanhã aberto 10:00:30 às 10:00:00 (abertura igual ao fechamento em minutos): a reserva pública recusa, a loja segue pronta
  UPDATE public.business_hours SET opens_at = '10:00:30', closes_at = '10:00:00' WHERE shop_id = v_loja AND weekday = v_dow;
  -- às 12:00: depois da abertura (10:00:30), onde a regra antiga ("fecha <= abre = dia seguinte") aceitava
  SELECT * INTO r FROM public.dz23_validate_public_booking(v_loja, v_prof, v_serv, v_as12, v_as12 + interval '30 minutes');
  IF r.reason IS DISTINCT FROM 'outside_business_hours' THEN
    RAISE EXCEPTION 'FALHOU: reserva pública em dia de abertura igual ao fechamento deveria dar outside_business_hours, veio %', coalesce(r.reason, 'ok');
  END IF;
  IF NOT coalesce((SELECT ready FROM public.shop_ready_for_bookings(v_loja) LIMIT 1), false) THEN
    RAISE EXCEPTION 'FALHOU: com os outros 6 dias válidos a loja segue pronta para agendar';
  END IF;

  -- (2) 00:00 às 00:00 (24 h): a reserva pública aceita às 10:00 e às 23:00
  UPDATE public.business_hours SET opens_at = '00:00', closes_at = '00:00' WHERE shop_id = v_loja AND weekday = v_dow;
  SELECT * INTO r FROM public.dz23_validate_public_booking(v_loja, v_prof, v_serv, v_as10, v_as10 + interval '30 minutes');
  IF r.reason IS NOT NULL THEN RAISE EXCEPTION 'FALHOU: 24 h deveria aceitar às 10:00, veio %', r.reason; END IF;

  -- (3) 18:00 às 02:00: aceita às 23:00 e recusa às 10:00
  UPDATE public.business_hours SET opens_at = '18:00', closes_at = '02:00' WHERE shop_id = v_loja AND weekday = v_dow;
  SELECT * INTO r FROM public.dz23_validate_public_booking(v_loja, v_prof, v_serv, v_as23, v_as23 + interval '30 minutes');
  IF r.reason IS NOT NULL THEN RAISE EXCEPTION 'FALHOU: 18:00 às 02:00 deveria aceitar às 23:00, veio %', r.reason; END IF;
  SELECT * INTO r FROM public.dz23_validate_public_booking(v_loja, v_prof, v_serv, v_as10, v_as10 + interval '30 minutes');
  IF r.reason IS DISTINCT FROM 'outside_business_hours' THEN RAISE EXCEPTION 'FALHOU: 18:00 às 02:00 deveria recusar às 10:00, veio %', coalesce(r.reason, 'ok'); END IF;

  -- (4) a prontidão: todos os dias com abertura igual ao fechamento = sem agenda válida (as duas funções)
  UPDATE public.business_hours SET opens_at = '10:00', closes_at = '10:00' WHERE shop_id = v_loja;
  SELECT ready, missing INTO r FROM public.shop_ready_for_bookings(v_loja);
  IF r.ready OR NOT ('no_valid_schedule' = ANY(r.missing)) THEN
    RAISE EXCEPTION 'FALHOU: sem dia válido a loja não está pronta (no_valid_schedule), veio % %', r.ready, r.missing;
  END IF;
  SELECT missing INTO v_faltando FROM public.barber_onboarding_readiness(v_loja);
  IF NOT ('no_valid_schedule' = ANY(v_faltando)) THEN
    RAISE EXCEPTION 'FALHOU: o onboarding da barbearia também diz no_valid_schedule, veio %', v_faltando;
  END IF;

  -- (5) a regra escondida "abre < fecha" do onboarding saiu: 18:00 às 02:00 e 09:00 às 00:00 contam como agenda válida
  UPDATE public.business_hours SET opens_at = '18:00', closes_at = '02:00' WHERE shop_id = v_loja;
  SELECT missing INTO v_faltando FROM public.barber_onboarding_readiness(v_loja);
  IF 'no_valid_schedule' = ANY(v_faltando) THEN RAISE EXCEPTION 'FALHOU: 18:00 às 02:00 é agenda válida no onboarding, veio %', v_faltando; END IF;
  UPDATE public.business_hours SET opens_at = '09:00', closes_at = '00:00' WHERE shop_id = v_loja;
  SELECT missing INTO v_faltando FROM public.barber_onboarding_readiness(v_loja);
  IF 'no_valid_schedule' = ANY(v_faltando) THEN RAISE EXCEPTION 'FALHOU: 09:00 às 00:00 é agenda válida no onboarding, veio %', v_faltando; END IF;

  ALTER TABLE public.business_hours ADD CONSTRAINT business_hours_duracao_check
    CHECK (closed OR opens_at IS NULL OR closes_at IS NULL OR closes_at <> opens_at OR closes_at = TIME '00:00') NOT VALID;
  RAISE NOTICE 'OK: duração zero na reserva pública e na prontidão';
END $$;

ROLLBACK;
