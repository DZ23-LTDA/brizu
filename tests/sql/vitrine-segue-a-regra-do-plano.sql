-- R64 (20261124003410): a vitrine e a reserva online perguntam à regra do plano. O mesmo estabelecimento passa por cada
-- situação, e todas as portas públicas são medidas logo depois da mudança, sem rotina nenhuma no meio:
--   em dia, teste, atraso dentro do período pago e plano concedido: página no ar E reserva online;
--   carência, vencido, teste acabado, plano gratuito e assinatura sem pagamento: página no ar, SEM reserva online;
--   suspenso pela plataforma (que oculta sozinho, mesmo se o pedido disser visível) e oculto pela dona: nem página nem reserva.
--   Sofia e a prontidão que a dona vê não olham se ela ocultou a página (já era assim); quem recusa é a reserva.
-- Na carência e no período pago, o horário já marcado segue: o cliente remarca e cancela. Nada fica gravado.
BEGIN;
CREATE TEMP TABLE prova(ord serial, situacao text, porta text, tipo text, abriu boolean) ON COMMIT DROP;
CREATE TEMP TABLE p(k text PRIMARY KEY, v uuid) ON COMMIT DROP;
CREATE FUNCTION pg_temp.v(_k text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT v FROM p WHERE k = _k $f$;

INSERT INTO p SELECT 'loja', id FROM public.shops WHERE slug = 'ci-semente-loja-a';
INSERT INTO p SELECT 'dona', owner_id FROM public.shops WHERE id = pg_temp.v('loja');
INSERT INTO p SELECT 'prof', professional_id FROM public.professional_services WHERE shop_id = pg_temp.v('loja') LIMIT 1;
INSERT INTO p SELECT 'serv', service_id FROM public.professional_services WHERE shop_id = pg_temp.v('loja') AND professional_id = pg_temp.v('prof') LIMIT 1;
INSERT INTO p SELECT k, gen_random_uuid() FROM unnest(ARRAY['cliente', 'ficha', 'horario_carencia', 'horario_atraso']) AS k;
DO $$ BEGIN
  IF pg_temp.v('serv') IS NULL THEN RAISE EXCEPTION 'falta a semente ci-semente-loja-a'; END IF;
END $$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users(id, email) VALUES (pg_temp.v('cliente'), 'prova-3410@teste.invalid');
INSERT INTO public.clients(id, shop_id, name, phone, auth_user_id)
VALUES (pg_temp.v('ficha'), pg_temp.v('loja'), 'Cliente', '61900003410', pg_temp.v('cliente'));
INSERT INTO public.appointments(id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
SELECT pg_temp.v(k), pg_temp.v('loja'), pg_temp.v('prof'), pg_temp.v('serv'), pg_temp.v('ficha'), i, i + interval '30 minutes', 'confirmed', 50
  FROM (VALUES
    ('horario_carencia', (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '6 days 10 hours') AT TIME ZONE 'America/Sao_Paulo'),
    ('horario_atraso', (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '7 days 10 hours') AT TIME ZONE 'America/Sao_Paulo')
  ) AS h(k, i);
UPDATE public.shops SET logo_url = id::text || '/logo.png', booking_start_with_professional = true, claim_status = 'claimed'
 WHERE id = pg_temp.v('loja');
DELETE FROM public.subscription_overrides WHERE shop_id = pg_temp.v('loja');
SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.mede(_situacao text, _plano text, _status text, _vence interval, _teste interval, _concedido boolean DEFAULT false, _suspenso boolean DEFAULT false,
                             _visivel boolean DEFAULT true)
RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  l uuid := pg_temp.v('loja');
  s uuid := pg_temp.v('serv');
  pr uuid := pg_temp.v('prof');
  i timestamptz := (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '5 days 15 hours') AT TIME ZONE 'America/Sao_Paulo';
  v_erro text;
  v_visitante text;
BEGIN
  DELETE FROM public.subscription_overrides WHERE shop_id = l;
  UPDATE public.shops
     SET plan = _plano, plan_status = _status, plan_expires_at = now() + _vence, trial_ends_at = now() + _teste,
         suspensa_em = CASE WHEN _suspenso THEN now() END, marketplace_visible = _visivel
   WHERE id = l;
  IF _concedido THEN
    INSERT INTO public.subscription_overrides(shop_id, new_plan, action, source, reason, granted_by, active)
    VALUES (l, 'pro', 'grant', 'manual', 'prova', pg_temp.v('dona'), true);
  END IF;

  -- a reserva de verdade, do cliente com conta e do visitante pelo link, desfeita logo em seguida
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.v('cliente'), 'role', 'authenticated')::text, true);
  BEGIN
    SELECT b.error INTO v_erro
      FROM public.book_appointment_safe(l, pr, s, pg_temp.v('ficha'), i, i + interval '30 minutes', 50, NULL) AS b;
    RAISE EXCEPTION USING ERRCODE = 'P3410', MESSAGE = coalesce(v_erro, 'reservou');
  EXCEPTION WHEN SQLSTATE 'P3410' THEN
    v_erro := SQLERRM;
  END;
  PERFORM set_config('request.jwt.claims', '', true);
  IF v_erro NOT IN ('reservou', 'shop_not_found') THEN
    RAISE EXCEPTION '%: a reserva pela API recusou por outro motivo: %', _situacao, v_erro;
  END IF;
  BEGIN
    SELECT g.error INTO v_visitante
      FROM public.book_appointment_guest(l, pr, s, i, i + interval '30 minutes', 'Visitante', '61988883410') AS g;
    RAISE EXCEPTION USING ERRCODE = 'P3410', MESSAGE = coalesce(v_visitante, 'reservou');
  EXCEPTION WHEN SQLSTATE 'P3410' THEN
    v_visitante := SQLERRM;
  END;

  INSERT INTO prova(situacao, porta, tipo, abriu)
  SELECT _situacao, x.porta, x.tipo, coalesce(x.abriu, false) FROM (VALUES
    ('página do estabelecimento', 'pagina', EXISTS (SELECT 1 FROM public.barber_catalog_profiles_scoped WHERE shop_id = l)),
    ('foto pública', 'pagina', private.storage_asset_is_public(l::text || '/logo.png')),
    ('números do perfil', 'pagina', EXISTS (SELECT 1 FROM public.shop_public_kpis WHERE shop_id = l)),
    ('botão de agendar', 'reserva', EXISTS (SELECT 1 FROM public.barber_catalog_profiles_scoped WHERE shop_id = l AND booking_enabled)),
    ('busca de quem agenda', 'reserva', EXISTS (SELECT 1 FROM public.marketplace_shops WHERE id = l)),
    ('busca por dia', 'reserva', public.brizu_catalogo_atende_no_dia(l, (i AT TIME ZONE 'America/Sao_Paulo')::date)),
    ('notas', 'reserva', EXISTS (SELECT 1 FROM public.marketplace_shop_stats WHERE shop_id = l)),
    ('serviços', 'reserva', EXISTS (SELECT 1 FROM public.public_services WHERE shop_id = l)),
    ('profissionais', 'reserva', EXISTS (SELECT 1 FROM public.public_professionals WHERE shop_id = l)),
    ('mais procurados', 'reserva', EXISTS (SELECT 1 FROM public.marketplace_top_services WHERE shop_id = l)
                                AND EXISTS (SELECT 1 FROM public.marketplace_top_professionals WHERE shop_id = l)),
    ('link: profissionais do serviço', 'reserva', EXISTS (SELECT 1 FROM public.list_public_booking_professionals(l, s))),
    ('link: preços', 'reserva', EXISTS (SELECT 1 FROM public.list_public_booking_prices(l))),
    ('link: equipe', 'reserva', EXISTS (SELECT 1 FROM public.list_public_booking_team(l))),
    ('link: janela do horário', 'reserva', EXISTS (SELECT 1 FROM public.resolve_public_booking_window(l, s, (i AT TIME ZONE 'America/Sao_Paulo')::date, '15:00'))),
    ('link: horário preso', 'reserva', private.shop_is_bookable(l)),
    ('gravação da reserva', 'reserva', (SELECT v.reason IS NULL FROM public.dz23_validate_public_booking(l, pr, s, i, i + interval '30 minutes') AS v)),
    ('reserva do visitante pelo link', 'reserva', v_visitante = 'reservou'),
    ('reserva pela API', 'reserva', v_erro = 'reservou'),
    ('Sofia', 'plano', private.brizu_recurso_liberado(l, 'link_agendamento')),
    ('prontidão que a dona vê', 'plano', (SELECT r.ready FROM public.shop_ready_for_bookings(l) AS r))
  ) AS x(porta, tipo, abriu);
END $f$;

-- cada linha muda o estabelecimento da anterior: a volta depois do pagamento é medida três vezes
SELECT pg_temp.mede('em dia', 'pro', 'active', interval '20 days', NULL);
SELECT pg_temp.mede('atraso no período pago', 'pro', 'past_due', interval '10 days', NULL);
SELECT pg_temp.mede('carência', 'pro', 'past_due', interval '-1 day', NULL);
SELECT pg_temp.mede('pagou na carência', 'pro', 'active', interval '30 days', NULL);
SELECT pg_temp.mede('carência ainda como active', 'pro', 'active', interval '-1 day', NULL);
SELECT pg_temp.mede('vencido', 'pro', 'past_due', interval '-10 days', NULL);
SELECT pg_temp.mede('pagou depois de vencido', 'pro', 'active', interval '30 days', NULL);
SELECT pg_temp.mede('sem pagamento', 'pro', 'unpaid', interval '10 days', NULL);
SELECT pg_temp.mede('sem pagamento, com plano concedido', 'pro', 'unpaid', interval '10 days', NULL, true);
SELECT pg_temp.mede('teste em dia', 'free', 'active', NULL, interval '5 days');
SELECT pg_temp.mede('teste acabado', 'free', 'active', NULL, interval '-1 day');
SELECT pg_temp.mede('plano gratuito', 'free', 'active', NULL, NULL);
SELECT pg_temp.mede('suspenso, com pedido visível', 'pro', 'active', interval '20 days', NULL, false, true);
SELECT pg_temp.mede('suspenso', 'pro', 'active', interval '20 days', NULL, false, true, false);
SELECT pg_temp.mede('oculto', 'pro', 'active', interval '20 days', NULL, false, false, false);

DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(situacao || ' / ' || porta || CASE WHEN abriu THEN ' abriu' ELSE ' fechou' END, E'\n' ORDER BY ord) INTO v
    FROM prova
   WHERE abriu IS DISTINCT FROM (CASE tipo
           WHEN 'pagina' THEN situacao NOT IN ('suspenso, com pedido visível', 'suspenso', 'oculto')
           ELSE (tipo = 'plano' AND situacao = 'oculto') OR situacao IN ('em dia', 'atraso no período pago', 'pagou na carência', 'pagou depois de vencido',
                             'sem pagamento, com plano concedido', 'teste em dia') END);
  IF v IS NOT NULL THEN RAISE EXCEPTION E'portas erradas:\n%', v; END IF;
  IF (SELECT count(*) FROM prova) <> 15 * 20 THEN RAISE EXCEPTION 'faltou medir porta: %', (SELECT count(*) FROM prova); END IF;
END $$;

-- o motivo que a dona lê
DO $$
DECLARE m text[];
BEGIN
  PERFORM pg_temp.mede('motivo', 'pro', 'past_due', interval '-1 day', NULL);
  SELECT r.missing INTO m FROM public.shop_ready_for_bookings(pg_temp.v('loja')) AS r;
  IF NOT m @> ARRAY['plan_not_active', 'plan_no_online_booking'] THEN RAISE EXCEPTION 'carência sem o motivo do plano: %', m; END IF;
  PERFORM pg_temp.mede('motivo', 'pro', 'past_due', interval '10 days', NULL);
  SELECT r.missing INTO m FROM public.shop_ready_for_bookings(pg_temp.v('loja')) AS r;
  IF m <> '{}' THEN RAISE EXCEPTION 'atraso no período pago não devia ter motivo: %', m; END IF;
END $$;

-- o horário já marcado segue: o próprio cliente remarca e cancela
CREATE FUNCTION pg_temp.como_cliente(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_ok boolean; v_erro text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.v('cliente'), 'role', 'authenticated')::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  EXECUTE _sql INTO v_ok, v_erro;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN CASE WHEN v_ok THEN 'ok' ELSE coalesce(v_erro, 'sem erro') END;
END $f$;
DO $$
DECLARE c record; v text; h uuid;
BEGIN
  FOR c IN SELECT * FROM (VALUES ('horario_carencia', interval '-1 day'), ('horario_atraso', interval '10 days')) AS t(k, vence) LOOP
    PERFORM pg_temp.mede('marcado', 'pro', 'past_due', c.vence, NULL);
    h := pg_temp.v(c.k);
    v := pg_temp.como_cliente(format('SELECT r.ok, r.error FROM public.reschedule_appointment_authorized(%L, %L) AS r', h,
           (SELECT starts_at + interval '1 hour' FROM public.appointments WHERE id = h)));
    IF v <> 'ok' THEN RAISE EXCEPTION '%: o cliente devia remarcar, veio %', c.k, v; END IF;
    v := pg_temp.como_cliente(format('SELECT r.ok, r.error FROM public.cancel_appointment(%L, NULL) AS r', h));
    IF v <> 'ok' OR (SELECT status FROM public.appointments WHERE id = h) <> 'canceled' THEN
      RAISE EXCEPTION '%: o cliente devia cancelar, veio %', c.k, v;
    END IF;
  END LOOP;
END $$;

-- todos os papéis: a porta pública responde o mesmo a qualquer pessoa, e a função do servidor recusa todas
INSERT INTO p SELECT k, gen_random_uuid() FROM unnest(ARRAY['sócia', 'administração', 'gerência', 'recepção', 'profissional', 'estranho']) AS k;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users(id, email) SELECT v, v || '@teste.invalid' FROM p WHERE k IN ('sócia', 'administração', 'gerência', 'recepção', 'profissional', 'estranho');
INSERT INTO public.shop_members(shop_id, user_id, role)
SELECT pg_temp.v('loja'), pg_temp.v(k), papel::public.member_role
  FROM (VALUES ('sócia', 'owner'), ('administração', 'admin'), ('gerência', 'manager'), ('recepção', 'reception'), ('profissional', 'professional')) AS m(k, papel);
SET LOCAL session_replication_role = origin;
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_papel text := CASE WHEN _quem = 'visitante sem conta' THEN 'anon' ELSE 'authenticated' END;
  v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_strip_nulls(json_build_object('sub', pg_temp.v(_quem), 'role', v_papel))::text, true);
  SET SESSION AUTHORIZATION authenticator;
  EXECUTE format('SET LOCAL ROLE %I', v_papel);
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN v := 'erro:' || SQLSTATE;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
DO $$
DECLARE s record; quem text; porta record; v text; n integer := 0;
BEGIN
  FOR s IN SELECT * FROM (VALUES ('em dia', 'active', interval '20 days', 'true'), ('carência', 'past_due', interval '-1 day', 'false')) AS t(nome, status, vence, espera) LOOP
    PERFORM pg_temp.mede('papéis', 'pro', s.status, s.vence, NULL);
    FOREACH quem IN ARRAY ARRAY['dona', 'sócia', 'administração', 'gerência', 'recepção', 'profissional', 'cliente', 'estranho', 'visitante sem conta'] LOOP
      FOR porta IN SELECT * FROM (VALUES
          ('equipe do link', 'EXISTS (SELECT 1 FROM public.list_public_booking_team(%1$L))', s.espera),
          ('preços do link', 'EXISTS (SELECT 1 FROM public.list_public_booking_prices(%1$L))', s.espera),
          ('profissionais do link', 'EXISTS (SELECT 1 FROM public.list_public_booking_professionals(%1$L, %2$L))', s.espera),
          ('busca por dia', 'public.brizu_catalogo_atende_no_dia(%1$L, ((now() AT TIME ZONE ''America/Sao_Paulo'')::date + 5))', s.espera),
          ('serviços públicos', 'EXISTS (SELECT 1 FROM public.public_services WHERE shop_id = %1$L)', s.espera),
          ('função nova', 'private.brizu_atende_online(%1$L)', s.espera),
          ('foto pública', 'private.storage_asset_is_public(%1$L || ''/logo.png'')', 'true'),
          ('prontidão, só do servidor', '(SELECT ready FROM public.shop_ready_for_bookings(%1$L))', 'erro:42501'),
          ('conclusão do cadastro, só do servidor', 'public.complete_beauty_onboarding(%1$L)', 'erro:42501')
        ) AS t(nome, consulta, espera) LOOP
        v := pg_temp.como(quem, 'SELECT (' || format(porta.consulta, pg_temp.v('loja')::text, pg_temp.v('serv')::text) || ')::text');
        IF v IS DISTINCT FROM porta.espera THEN
          RAISE EXCEPTION '% / % / %: esperado %, veio %', s.nome, quem, porta.nome, porta.espera, v;
        END IF;
        n := n + 1;
      END LOOP;
    END LOOP;
  END LOOP;
  IF n <> 2 * 9 * 9 THEN RAISE EXCEPTION 'faltou medir papel: %', n; END IF;
END $$;

-- o anônimo lê as visões que chamam a função nova
SET LOCAL ROLE anon;
SELECT count(*) FROM public.public_services;
SELECT count(*) FROM public.public_professionals;
SELECT count(*) FROM public.marketplace_shop_stats;
SELECT count(*) FROM public.marketplace_top_services;
SELECT count(*) FROM public.marketplace_top_professionals;
RESET ROLE;

-- catraca: função ou visão que volte a decidir por plan_status = 'active' reprova aqui
DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(x.nome, ', ') INTO v FROM (
    SELECT n.nspname || '.' || p.proname AS nome
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'private') AND p.prokind = 'f'
       AND (p.prosrc ~* 'plan_status\s*(=|<>|!=|IS DISTINCT FROM|IS NOT DISTINCT FROM|IN \()\s*''active''\s*(?!,)'
            OR p.prosrc ~* '''active''(::text)?\s*(=|<>|!=)\s*(\w+\.)?plan_status')
    UNION ALL
    SELECT n.nspname || '.' || c.relname
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('public', 'dz23_public_projection') AND c.relkind IN ('v', 'm')
       AND pg_get_viewdef(c.oid) ~ 'plan_status = ''active'''
  ) AS x
  -- só escolhe o motivo que a dona lê; na mesma linha, quem decide é private.brizu_recurso_liberado
  WHERE x.nome <> 'public.shop_ready_for_bookings';
  IF v IS NOT NULL THEN RAISE EXCEPTION 'decide por plan_status = active em vez da regra do plano: %', v; END IF;
END $$;
ROLLBACK;
