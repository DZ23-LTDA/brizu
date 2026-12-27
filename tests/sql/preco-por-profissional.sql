-- F1 da onda 3 (migração 20261124003200): preço e duração por profissional, "a partir de" e a
-- confirmação do valor final. Transação desfeita no fim.
\set ON_ERROR_STOP 1
BEGIN;

DO $$
DECLARE
  v_dono uuid := gen_random_uuid();
  v_prof uuid := gen_random_uuid();
  v_outro uuid := gen_random_uuid();
  v_gerente uuid := gen_random_uuid();
  v_socia uuid := gen_random_uuid();
  v_loja uuid := gen_random_uuid();
  v_loja2 uuid := gen_random_uuid();
  v_senior uuid := gen_random_uuid();
  v_junior uuid := gen_random_uuid();
  v_fixo uuid := gen_random_uuid();
  v_partir uuid := gen_random_uuid();
  v_combinar uuid := gen_random_uuid();
  v_cli uuid := gen_random_uuid();
  v_h timestamptz := (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '3 days 10 hours')
                     AT TIME ZONE 'America/Sao_Paulo';
  v_a uuid; v_b uuid; v_c uuid; v_d uuid; v_e uuid; v_f uuid; v_g uuid;
  v_r record;
  v_j jsonb;
  v_n int;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'preco-prof-' || u || '@teste.invalid' FROM unnest(ARRAY[v_dono, v_prof, v_outro, v_gerente, v_socia]) u;
  INSERT INTO public.shops (ramos, id, owner_id, name, slug, city, timezone, trial_ends_at, bookings_enabled, marketplace_visible, plan_status)
  VALUES (ARRAY['barbearia'], v_loja, v_dono, 'Preço por profissional', 'preco-prof-' || v_loja, 'São Paulo', 'America/Sao_Paulo', now() + interval '20 days', true, true, 'active'),
         (ARRAY['barbearia'], v_loja2, v_outro, 'Outra loja', 'preco-prof-' || v_loja2, 'São Paulo', 'America/Sao_Paulo', now() + interval '20 days', true, true, 'active');
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dono, 'owner'), (v_loja, v_prof, 'professional'), (v_loja2, v_outro, 'owner'),
         (v_loja, v_gerente, 'manager'), (v_loja, v_socia, 'admin');
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '00:00', '23:59', false FROM generate_series(0, 6) d;
  INSERT INTO public.professionals (id, shop_id, name, active, user_id)
  VALUES (v_senior, v_loja, 'Sênior', true, v_prof), (v_junior, v_loja, 'Júnior', true, NULL);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible, preco_tipo)
  VALUES (v_fixo, v_loja, 'Corte', 50, 30, true, true, 'fixo'),
         (v_partir, v_loja, 'Coloração', 80, 60, true, true, 'a_partir_de'),
         (v_combinar, v_loja, 'Projeto', 0, 60, true, true, 'a_combinar');
  INSERT INTO public.professional_services (shop_id, professional_id, service_id, price, duration_minutes)
  VALUES (v_loja, v_senior, v_fixo, 90, 20), (v_loja, v_junior, v_fixo, NULL, NULL),
         (v_loja, v_senior, v_partir, 120, NULL), (v_loja, v_junior, v_partir, NULL, NULL),
         (v_loja, v_senior, v_combinar, NULL, NULL);
  INSERT INTO public.clients (id, shop_id, name, phone) VALUES (v_cli, v_loja, 'C', '11955559201');
  SET LOCAL session_replication_role = origin;

  -- 1. autoridade: o do profissional quando existe; sem ele, o do serviço
  SELECT * INTO v_r FROM public.dz23_validate_public_booking(v_loja, v_senior, v_fixo, v_h, v_h + interval '20 minutes');
  IF v_r.reason IS NOT NULL OR v_r.authoritative_price <> 90 OR v_r.authoritative_duration_minutes <> 20 THEN
    RAISE EXCEPTION '1a: sênior devia ser 90 em 20 min (%)', v_r;
  END IF;
  SELECT * INTO v_r FROM public.dz23_validate_public_booking(v_loja, v_senior, v_fixo, v_h, v_h + interval '30 minutes');
  IF v_r.reason IS DISTINCT FROM 'duration_mismatch' THEN
    RAISE EXCEPTION '1b: a duração do serviço não vale para a sênior (%)', v_r;
  END IF;
  SELECT * INTO v_r FROM public.dz23_validate_public_booking(v_loja, v_junior, v_fixo, v_h, v_h + interval '30 minutes');
  IF v_r.reason IS NOT NULL OR v_r.authoritative_price <> 50 OR v_r.authoritative_duration_minutes <> 30 THEN
    RAISE EXCEPTION '1c: júnior devia ser o do serviço (%)', v_r;
  END IF;
  SELECT * INTO v_r FROM public.dz23_validate_public_booking(v_loja, v_senior, v_partir, v_h, v_h + interval '60 minutes');
  IF v_r.reason IS NOT NULL OR v_r.authoritative_price <> 120 OR v_r.authoritative_duration_minutes <> 60 THEN
    RAISE EXCEPTION '1d: só o preço é próprio (%)', v_r;
  END IF;

  -- 2. a lista pública traz o valor de cada um, como visitante
  SET LOCAL ROLE anon;
  SELECT count(*) INTO v_n FROM public.list_public_booking_prices(v_loja);
  SELECT * INTO v_r FROM public.list_public_booking_prices(v_loja) WHERE service_id = v_fixo AND professional_id = v_senior;
  RESET ROLE;
  IF v_n <> 5 OR v_r.price <> 90 OR v_r.duration_minutes <> 20 OR v_r.preco_tipo <> 'fixo' THEN
    RAISE EXCEPTION '2a: lista pública (% linhas, %)', v_n, v_r;
  END IF;
  UPDATE public.services SET public_visible = false WHERE id = v_partir;
  SELECT count(*) INTO v_n FROM public.list_public_booking_prices(v_loja);
  IF v_n <> 3 THEN RAISE EXCEPTION '2b: serviço oculto apareceu na lista pública (%)', v_n; END IF;
  UPDATE public.services SET public_visible = true WHERE id = v_partir;

  -- 3. limites dos valores
  BEGIN
    UPDATE public.professional_services SET price = -1 WHERE professional_id = v_junior AND service_id = v_fixo;
    RAISE EXCEPTION '3a: aceitou preço negativo';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.professional_services SET price = 'NaN' WHERE professional_id = v_junior AND service_id = v_fixo;
    RAISE EXCEPTION '3b: aceitou preço NaN';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.professional_services SET duration_minutes = 0 WHERE professional_id = v_junior AND service_id = v_fixo;
    RAISE EXCEPTION '3c: aceitou duração zero';
  EXCEPTION WHEN check_violation THEN NULL; END;

  -- 3d. o valor próprio é da dona e da sócia: a gerente, na mesma gravação da tela, é recusada
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', v_gerente)::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    INSERT INTO public.professional_services (shop_id, professional_id, service_id, price, duration_minutes)
    VALUES (v_loja, v_junior, v_fixo, 1, 10)
    ON CONFLICT (professional_id, service_id) DO UPDATE SET price = excluded.price, duration_minutes = excluded.duration_minutes;
    RAISE EXCEPTION '3d: a gerente gravou o valor próprio';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  UPDATE public.professional_services SET price = 1 WHERE professional_id = v_junior AND service_id = v_fixo;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 0 THEN RAISE EXCEPTION '3d: a gerente alterou o valor próprio'; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', v_socia)::text, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id, price, duration_minutes)
  VALUES (v_loja, v_junior, v_fixo, 55, 30)
  ON CONFLICT (professional_id, service_id) DO UPDATE SET price = excluded.price, duration_minutes = excluded.duration_minutes;
  RESET ROLE;
  IF (SELECT price FROM public.professional_services WHERE professional_id = v_junior AND service_id = v_fixo) IS DISTINCT FROM 55 THEN
    RAISE EXCEPTION '3d: a sócia não gravou o valor próprio';
  END IF;
  UPDATE public.professional_services SET price = NULL, duration_minutes = NULL
   WHERE professional_id = v_junior AND service_id = v_fixo;

  -- 4. a marca nasce certa, por quem quer que insira
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SELECT appointment_id INTO v_a FROM public.book_appointment_admin(v_loja, v_junior, v_fixo, v_cli, v_h, v_h + interval '30 minutes', 50);
  SELECT appointment_id INTO v_b FROM public.book_appointment_admin(v_loja, v_senior, v_partir, v_cli, v_h, v_h + interval '60 minutes', 120);
  SELECT appointment_id INTO v_c FROM public.book_appointment_admin(v_loja, v_senior, v_combinar, v_cli, v_h + interval '1 hour', v_h + interval '2 hours', 0);
  SELECT appointment_id INTO v_d FROM public.book_appointment_admin(v_loja, v_senior, v_partir, v_cli, v_h + interval '2 hours', v_h + interval '3 hours', 0);
  SELECT appointment_id INTO v_e FROM public.book_appointment_admin(v_loja, v_junior, v_partir, v_cli, v_h + interval '1 hour', v_h + interval '2 hours', 80);
  IF v_a IS NULL OR v_b IS NULL OR v_c IS NULL OR v_d IS NULL OR v_e IS NULL THEN
    RAISE EXCEPTION '4: uma das reservas não entrou';
  END IF;
  SELECT string_agg(preco_a_confirmar::text, ',' ORDER BY array_position(ARRAY[v_a, v_b, v_c, v_d, v_e], id)) AS s INTO v_r
    FROM public.appointments WHERE id IN (v_a, v_b, v_c, v_d, v_e);
  IF v_r.s <> 'false,true,true,false,true' THEN
    RAISE EXCEPTION '4: fixo, a partir de, a combinar, pacote (zero), a partir de = %', v_r.s;
  END IF;

  -- 5. a confirmar não conclui, e o preço não muda por fora
  BEGIN
    PERFORM public.complete_appointment_with_consumption(v_b, v_dono);
    RAISE EXCEPTION '5a: concluiu com preço a confirmar';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'preco_a_confirmar' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.appointments SET price = 100 WHERE id = v_b;
    RAISE EXCEPTION '5b: desconto entrou antes do valor final';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'preco_a_confirmar' THEN RAISE; END IF;
  END;
  -- prêmio ou pacote que zera encerra a pendência
  UPDATE public.appointments SET price = 0 WHERE id = v_e;
  IF (SELECT preco_a_confirmar FROM public.appointments WHERE id = v_e) THEN
    RAISE EXCEPTION '5c: zerado continuou a confirmar';
  END IF;

  -- 6. quem pode confirmar: sem sessão, outra loja e colega não
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  v_j := public.brizu_confirmar_preco_do_atendimento(v_b, 150);
  IF v_j->>'code' IS DISTINCT FROM 'SEM_SESSAO' THEN RAISE EXCEPTION '6a: %', v_j; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', v_outro)::text, true);
  v_j := public.brizu_confirmar_preco_do_atendimento(v_b, 150);
  IF v_j->>'code' IS DISTINCT FROM 'NAO_ENCONTRADO' THEN RAISE EXCEPTION '6b: dona de outra loja: %', v_j; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', v_prof)::text, true);
  v_j := public.brizu_confirmar_preco_do_atendimento(v_a, 50);
  IF v_j->>'code' IS DISTINCT FROM 'NAO_ENCONTRADO' THEN RAISE EXCEPTION '6c: atendimento do colega: %', v_j; END IF;
  IF has_function_privilege('anon', 'public.brizu_confirmar_preco_do_atendimento(uuid, numeric)', 'EXECUTE') THEN
    RAISE EXCEPTION '6d: visitante pode chamar a confirmação';
  END IF;

  -- 7. o próprio profissional confirma; valores recusados e repetição
  v_j := public.brizu_confirmar_preco_do_atendimento(v_b, 100);
  IF v_j->>'code' IS DISTINCT FROM 'ABAIXO_DO_ANUNCIADO' THEN RAISE EXCEPTION '7a: %', v_j; END IF;
  v_j := public.brizu_confirmar_preco_do_atendimento(v_b, 'NaN');
  IF v_j->>'code' IS DISTINCT FROM 'DADOS_INVALIDOS' THEN RAISE EXCEPTION '7b: %', v_j; END IF;
  UPDATE public.appointments SET payment_hold_until = now() + interval '10 minutes' WHERE id = v_b;
  v_j := public.brizu_confirmar_preco_do_atendimento(v_b, 150);
  IF v_j->>'code' IS DISTINCT FROM 'PAGAMENTO_EM_ANDAMENTO' THEN RAISE EXCEPTION '7c: %', v_j; END IF;
  UPDATE public.appointments SET payment_hold_until = NULL WHERE id = v_b;
  v_j := public.brizu_confirmar_preco_do_atendimento(v_b, 150.004);
  IF NOT (v_j->>'ok')::boolean OR (v_j->>'preco')::numeric <> 150 THEN RAISE EXCEPTION '7d: %', v_j; END IF;
  v_j := public.brizu_confirmar_preco_do_atendimento(v_b, 150);
  IF NOT (v_j->>'idempotente')::boolean THEN RAISE EXCEPTION '7e: repetição: %', v_j; END IF;
  v_j := public.brizu_confirmar_preco_do_atendimento(v_b, 200);
  IF v_j->>'code' IS DISTINCT FROM 'PRECO_JA_CONFIRMADO' THEN RAISE EXCEPTION '7f: %', v_j; END IF;
  SELECT count(*) INTO v_n FROM public.appointment_status_history
   WHERE appointment_id = v_b AND evento = 'preco' AND feito_por = v_prof
     AND (detalhes->>'de')::numeric = 120 AND (detalhes->>'para')::numeric = 150;
  IF v_n <> 1 THEN RAISE EXCEPTION '7g: histórico com % linhas', v_n; END IF;

  -- 8. confirmado, conclui, e a receita sai do valor final
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM public.complete_appointment_with_consumption(v_b, v_dono);
  SELECT count(*) INTO v_n FROM public.finance_entries WHERE appointment_id = v_b AND amount_cents = 15000;
  IF v_n <> 1 THEN RAISE EXCEPTION '8: receita do valor final com % linhas', v_n; END IF;

  -- 9. "a combinar" sem valor não prende ninguém: só a conclusão espera. Falta, cancelamento e
  --    check-in seguem, e depois do valor (ou de zero, quando é cortesia) conclui
  SELECT appointment_id INTO v_f FROM public.book_appointment_admin(v_loja, v_senior, v_combinar, v_cli, v_h + interval '3 hours', v_h + interval '4 hours', 0);
  SELECT appointment_id INTO v_g FROM public.book_appointment_admin(v_loja, v_senior, v_combinar, v_cli, v_h + interval '4 hours', v_h + interval '5 hours', 0);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', v_dono)::text, true);
  v_j := public.brizu_mudar_status_atendimento(v_f, 'no_show');
  IF NOT (v_j->>'ok')::boolean THEN RAISE EXCEPTION '9a: falta presa: %', v_j; END IF;
  SELECT * INTO v_r FROM public.cancel_appointment(v_g, 'desistiu');
  IF NOT v_r.ok THEN RAISE EXCEPTION '9b: cancelamento preso: %', v_r; END IF;
  v_j := public.brizu_confirmar_preco_do_atendimento(v_g, 100);
  IF v_j->>'code' IS DISTINCT FROM 'ESTADO_INVALIDO' THEN RAISE EXCEPTION '9c: %', v_j; END IF;
  UPDATE public.appointments SET starts_at = now() - interval '10 minutes', ends_at = now() + interval '50 minutes' WHERE id = v_c;
  v_j := public.brizu_fazer_checkin(v_c, 'equipe');
  IF NOT (v_j->>'ok')::boolean THEN RAISE EXCEPTION '9d: check-in preso: %', v_j; END IF;
  v_j := public.brizu_confirmar_preco_do_atendimento(v_c, 0);
  IF NOT (v_j->>'ok')::boolean THEN RAISE EXCEPTION '9e: cortesia: %', v_j; END IF;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM public.complete_appointment_with_consumption(v_c, v_dono);
  IF (SELECT status FROM public.appointments WHERE id = v_c) <> 'completed' THEN
    RAISE EXCEPTION '9f: não concluiu depois do valor';
  END IF;

  -- 10. "qualquer profissional": vale o preço e a duração de quem ficou com o atendimento
  UPDATE public.professionals SET active = false WHERE id = v_junior;
  SELECT * INTO v_r FROM public.book_appointment_any_professional_admin(
    v_loja, v_fixo, v_cli, v_h + interval '6 hours', v_h + interval '6 hours 30 minutes', 50, NULL);
  IF NOT v_r.ok OR v_r.professional_id <> v_senior THEN RAISE EXCEPTION '10a: %', v_r; END IF;
  SELECT price, ends_at - starts_at AS duracao INTO v_r FROM public.appointments WHERE id = v_r.appointment_id;
  IF v_r.price <> 90 OR v_r.duracao <> interval '20 minutes' THEN RAISE EXCEPTION '10b: sênior: %', v_r; END IF;
  UPDATE public.professionals SET active = (id = v_junior) WHERE id IN (v_junior, v_senior);
  SELECT * INTO v_r FROM public.book_appointment_any_professional_admin(
    v_loja, v_fixo, v_cli, v_h + interval '7 hours', v_h + interval '7 hours 30 minutes', 50, NULL);
  SELECT price, ends_at - starts_at AS duracao INTO v_r FROM public.appointments WHERE id = v_r.appointment_id;
  IF v_r.price IS DISTINCT FROM 50 OR v_r.duracao IS DISTINCT FROM interval '30 minutes' THEN
    RAISE EXCEPTION '10c: júnior: %', v_r;
  END IF;

  -- anunciado como "a partir de" 80, antes de o serviço virar "a combinar" (conferido no 12)
  SELECT appointment_id INTO v_e FROM public.book_appointment_admin(v_loja, v_junior, v_partir, v_cli, v_h + interval '8 hours', v_h + interval '9 hours', 80);
  IF v_e IS NULL THEN RAISE EXCEPTION '11: a reserva "a partir de" não entrou'; END IF;

  -- 11. "a combinar" não guarda valor, venha ele do profissional, do serviço ou de antes da troca
  UPDATE public.professional_services SET price = 70 WHERE professional_id = v_senior AND service_id = v_combinar;
  UPDATE public.services SET price = 60 WHERE id = v_combinar;
  UPDATE public.services SET preco_tipo = 'a_combinar' WHERE id = v_partir;
  SELECT count(*) INTO v_n FROM public.services sv LEFT JOIN public.professional_services ps ON ps.service_id = sv.id
   WHERE sv.id IN (v_combinar, v_partir) AND (sv.price <> 0 OR ps.price IS NOT NULL);
  IF v_n <> 0 THEN RAISE EXCEPTION '11: "a combinar" guardou valor (% linhas)', v_n; END IF;

  -- 12. "a combinar" nasce sem valor, mesmo que uma repetição copie o anterior; quem viu "a partir de" mantém o piso
  SELECT appointment_id INTO v_f FROM public.book_appointment_admin(v_loja, v_junior, v_combinar, v_cli, v_h + interval '9 hours', v_h + interval '10 hours', 200);
  SELECT price, preco_a_confirmar INTO v_r FROM public.appointments WHERE id = v_f;
  IF v_r.price IS DISTINCT FROM 0 OR v_r.preco_a_confirmar IS NOT TRUE THEN RAISE EXCEPTION '12a: nasceu com valor: %', v_r; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', v_dono)::text, true);
  v_j := public.brizu_confirmar_preco_do_atendimento(v_f, 150);
  IF NOT coalesce((v_j->>'ok')::boolean, false) THEN RAISE EXCEPTION '12b: %', v_j; END IF;
  v_j := public.brizu_confirmar_preco_do_atendimento(v_e, 50);
  IF v_j->>'code' IS DISTINCT FROM 'ABAIXO_DO_ANUNCIADO' THEN RAISE EXCEPTION '12c: %', v_j; END IF;

  -- 12d. falta com o valor ainda a confirmar: cobra sobre o anunciado (80 a 50% = 40); no "a combinar", zero
  INSERT INTO public.barber_cancellation_policies (shop_id, enabled, no_show_percent) VALUES (v_loja, true, 50)
  ON CONFLICT (shop_id) DO UPDATE SET enabled = true, no_show_percent = 50;
  SELECT appointment_id INTO v_f FROM public.book_appointment_admin(v_loja, v_junior, v_combinar, v_cli, v_h + interval '12 hours', v_h + interval '13 hours', 200);
  -- (marcar a falta já grava a cobrança na mesma transação e devolve o valor)
  v_j := public.brizu_mudar_status_atendimento(v_e, 'no_show');
  IF v_j->>'ok' IS DISTINCT FROM 'true' OR (v_j->>'charge_amount')::numeric IS DISTINCT FROM 40 THEN
    RAISE EXCEPTION '12d: falta do "a partir de": %', v_j;
  END IF;
  v_j := public.brizu_mudar_status_atendimento(v_f, 'no_show');
  IF v_j->>'ok' IS DISTINCT FROM 'true' OR (v_j->>'charge_amount')::numeric IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION '12e: falta do "a combinar" cobrou o preço copiado: %', v_j;
  END IF;
  SELECT string_agg(charge_amount::numeric(10,2)::text, ',' ORDER BY charge_amount) AS s INTO v_r
    FROM public.barber_no_show_events WHERE appointment_id IN (v_e, v_f);
  IF v_r.s IS DISTINCT FROM '0.00,40.00' THEN RAISE EXCEPTION '12f: valores gravados da falta: %', v_r.s; END IF;

  -- 13. agendar com pacote confere a duração do profissional (a recusa seguinte já é a do pacote)
  UPDATE public.professionals SET active = true WHERE id = v_senior;
  v_j := public.brizu_agendar_com_pacote(v_loja, v_senior, v_fixo, v_cli, v_h + interval '11 hours', v_h + interval '11 hours 30 minutes', gen_random_uuid());
  IF v_j->>'code' IS DISTINCT FROM 'DURACAO_INVALIDA' THEN RAISE EXCEPTION '13a: %', v_j; END IF;
  v_j := public.brizu_agendar_com_pacote(v_loja, v_senior, v_fixo, v_cli, v_h + interval '11 hours', v_h + interval '11 hours 20 minutes', gen_random_uuid());
  IF v_j->>'code' IS NULL OR v_j->>'code' = 'DURACAO_INVALIDA' THEN RAISE EXCEPTION '13b: %', v_j; END IF;

  -- 14. vitrine: preço que varia por profissional sai como "a partir de" o menor; preço único fica como era
  UPDATE public.professionals SET active = true WHERE id IN (v_junior, v_senior);
  UPDATE public.shops SET claim_status = 'claimed', business_type = 'barbearia' WHERE id = v_loja;
  SELECT item INTO v_j FROM dz23_public_projection.barber_catalog_profiles c, jsonb_array_elements(c.services) item
   WHERE c.shop_id = v_loja AND item->>'nome' = (SELECT name FROM public.services WHERE id = v_fixo);
  IF v_j->>'preco_tipo' IS DISTINCT FROM 'a_partir_de'
     OR (v_j->>'valor_centavos')::bigint IS DISTINCT FROM (
       SELECT (min(coalesce(ps.price, sv.price)) * 100)::bigint
         FROM public.professional_services ps JOIN public.services sv ON sv.id = ps.service_id
        WHERE sv.id = v_fixo) THEN
    RAISE EXCEPTION '14a: %', v_j;
  END IF;
  UPDATE public.professional_services SET price = NULL WHERE service_id = v_fixo;
  SELECT item INTO v_j FROM dz23_public_projection.barber_catalog_profiles c, jsonb_array_elements(c.services) item
   WHERE c.shop_id = v_loja AND item->>'nome' = (SELECT name FROM public.services WHERE id = v_fixo);
  IF v_j IS NULL OR v_j ? 'preco_tipo' THEN RAISE EXCEPTION '14b: %', v_j; END IF;

  -- 15. "a combinar" pago com pacote: nada a confirmar, e conclui
  WITH pacote AS (
    INSERT INTO public.service_packages (shop_id, name, total_sessions, price_cents, service_ids)
    VALUES (v_loja, 'Pacote', 5, 50000, ARRAY[v_combinar]) RETURNING id)
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used, status)
  SELECT v_loja, v_cli, id, 5, 0, 'active' FROM pacote RETURNING id INTO v_g;
  v_j := public.brizu_agendar_com_pacote(v_loja, v_senior, v_combinar, v_cli, v_h + interval '1 day', v_h + interval '1 day 1 hour', v_g);
  IF NOT coalesce((v_j->>'ok')::boolean, false) THEN RAISE EXCEPTION '15a: %', v_j; END IF;
  SELECT count(*) INTO v_n FROM public.appointments
   WHERE id = (v_j->>'appointment_id')::uuid AND price = 0 AND NOT preco_a_confirmar;
  IF v_n <> 1 THEN RAISE EXCEPTION '15b: ficou a confirmar'; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'service_role')::text, true);
  PERFORM public.complete_appointment_with_consumption((v_j->>'appointment_id')::uuid, v_dono);
  IF (SELECT status FROM public.appointments WHERE id = (v_j->>'appointment_id')::uuid) <> 'completed' THEN
    RAISE EXCEPTION '15c: não concluiu';
  END IF;
  -- 15d. o mesmo pela Sofia: ela debita o pacote e o atendimento não fica a confirmar
  SET LOCAL session_replication_role = replica;
  WITH conversa AS (
    INSERT INTO public.whatsapp_conversations (shop_id, phone) VALUES (v_loja, '11955550015') RETURNING id)
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
  SELECT id, v_loja, 'inbound', 'sim' FROM conversa RETURNING id INTO v_f;
  SET LOCAL session_replication_role = origin;
  SELECT * INTO v_r FROM public.sofia_reservar_por_mensagem(v_f, gen_random_uuid(), v_loja, v_senior, v_combinar, v_cli,
    v_h + interval '2 days', v_h + interval '2 days 1 hour', 0);
  IF NOT (v_r.ok AND v_r.pacote_consumido) THEN RAISE EXCEPTION '15d: %', to_jsonb(v_r); END IF;
  SELECT count(*) INTO v_n FROM public.appointments WHERE id = v_r.reserva_id AND price = 0 AND NOT preco_a_confirmar;
  IF v_n <> 1 THEN RAISE EXCEPTION '15d: pago com pacote pela Sofia ficou a confirmar'; END IF;

  -- 16. a pendência só sai pelas rotinas do banco: a sessão da equipe não grava em appointments
  IF has_table_privilege('authenticated', 'public.appointments', 'UPDATE')
     OR has_any_column_privilege('authenticated', 'public.appointments', 'UPDATE')
     OR has_any_column_privilege('anon', 'public.appointments', 'UPDATE') THEN
    RAISE EXCEPTION '16: UPDATE direto em appointments pularia a confirmação do valor';
  END IF;
  IF has_any_column_privilege('authenticated', 'public.appointment_status_history', 'INSERT')
     OR has_any_column_privilege('anon', 'public.appointment_status_history', 'INSERT') THEN
    RAISE EXCEPTION '16b: um evento de pacote gravado pela sessão pularia a confirmação do valor';
  END IF;

  -- 17. "a partir de" 100 com sinal de 20 online e final 150: a comanda só abre com o valor final, cobra 150, falta
  --     receber 130, e a receita (uma só) e a comissão saem de 150
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', v_dono)::text, true);
  UPDATE public.professionals SET commission_pct = 10 WHERE id = v_junior;
  UPDATE public.services SET price = 100, commission_pct = NULL WHERE id = v_partir;
  UPDATE public.professional_services SET price = NULL WHERE service_id = v_partir;
  FOR v_n IN 1..2 LOOP
    SELECT appointment_id INTO v_f FROM public.book_appointment_admin(v_loja, v_junior, v_partir, v_cli,
      v_h + v_n * interval '1 day', v_h + v_n * interval '1 day' + interval '1 hour', 100);
    IF v_f IS NULL THEN RAISE EXCEPTION '17a: não agendou'; END IF;
    INSERT INTO public.customer_payments
      (shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, refunded_cents, method, status, provider, provider_payment_id)
    VALUES (v_loja, v_f, v_cli, 2000, 2000, 0, 'CARD', 'PAID', 'STRIPE', 'pi_prova' || replace(v_f::text, '-', ''));
    SELECT * INTO v_r FROM public.brizu_abrir_comanda_do_atendimento(v_loja, v_f);
    IF v_r.ok OR v_r.reason IS DISTINCT FROM 'preco_a_confirmar' OR EXISTS (SELECT 1 FROM public.comandas WHERE appointment_id = v_f) THEN
      RAISE EXCEPTION '17b: a comanda abriu sem o valor final (%)', v_r;
    END IF;
    v_j := public.brizu_confirmar_preco_do_atendimento(v_f, 150);
    IF NOT coalesce((v_j->>'ok')::boolean, false) THEN RAISE EXCEPTION '17c: %', v_j; END IF;
    -- na segunda volta conclui antes de cobrar: a comanda assume a mesma receita
    IF v_n = 2 THEN
      PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'service_role')::text, true);
      PERFORM public.complete_appointment_with_consumption(v_f, v_dono);
      PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', v_dono)::text, true);
    END IF;
    SELECT comanda_id INTO v_g FROM public.brizu_abrir_comanda_do_atendimento(v_loja, v_f);
    SELECT (SELECT sum(total_cents) FROM public.comanda_items WHERE comanda_id = v_g) AS total, o.pago_cents
      INTO v_r FROM public.brizu_pago_online_da_comanda(v_loja, v_g) o;
    IF v_r.total IS DISTINCT FROM 15000 OR v_r.pago_cents IS DISTINCT FROM 2000 THEN
      RAISE EXCEPTION '17d: a comanda devia ser 150, com 20 online e 130 a receber (%)', v_r;
    END IF;
    SELECT * INTO v_r FROM public.dz23_close_comanda(v_loja, v_g, 'pix', 0, NULL, NULL, 2000);
    IF NOT v_r.ok OR v_r.total_cents <> 15000 OR v_r.pago_online_cents <> 2000 OR v_r.sobra_online_cents <> 0 THEN
      RAISE EXCEPTION '17e: %', v_r;
    END IF;
    IF v_n = 1 THEN
      PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'service_role')::text, true);
      PERFORM public.complete_appointment_with_consumption(v_f, v_dono);
      PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', v_dono)::text, true);
    END IF;
    SELECT count(*) AS linhas, sum(amount_cents) AS valor, sum(pago_online_cents) AS online INTO v_r
      FROM public.finance_entries WHERE appointment_id = v_f AND kind = 'income';
    IF v_r.linhas <> 1 OR v_r.valor <> 15000 OR v_r.online <> 2000 THEN RAISE EXCEPTION '17f: receita %', v_r; END IF;
    IF (SELECT sum(amount) FROM public.commissions WHERE appointment_id = v_f) IS DISTINCT FROM 15.00 THEN
      RAISE EXCEPTION '17g: a comissão não saiu de 150';
    END IF;
  END LOOP;

  RAISE NOTICE 'ok: preço e duração por profissional, e valor a confirmar';
END $$;

ROLLBACK;
