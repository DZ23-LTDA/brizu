-- Fixture do e2e da tela "Repetir" da Agenda (R021, fatia 4).
--
-- Cria, com IDs FIXOS (e2470000-…), tudo o que o spec usa, sem tocar na semente
-- do CI (ci-semente-*):
--   - a dona (e2e-repetir-dona) e a recepção (e2e-repetir-recepcao);
--   - a loja, com horário 08:00–20:00 nos 7 dias, um profissional, um serviço de
--     30 min a R$ 50 e dois clientes;
--   - dois atendimentos de origem no dia-alvo: às 10:00 (o desktop, pela dona) e
--     às 15:00 (o celular, pela recepção);
--   - nas datas da série semanal de 4 (dia-alvo + 7, + 14, + 21 e + 28):
--       + 7   livre;
--       + 14  feriado nacional da loja (o dia todo): recusa "feriado";
--       + 21  compromisso no Google às 10:00 e às 15:00: aviso que se confirma;
--       + 28  outro atendimento às 10:00 e às 15:00: recusa "ocupado".
-- Tudo sai no fim por scripts/e2e/remover-agenda-repetir.sql, pelos mesmos IDs.
--
-- A senha é sorteada AQUI, no banco: nenhum comando a leva como texto. A ÚNICA
-- saída é a senha, lida pelo executor (scripts/e2e/agenda-repetir-banco-local.sh),
-- que a guarda numa variável e não a imprime. O token da execução entra no nome
-- da loja: o spec só segue se o app mostrar esse nome (prova de que lê ESTE
-- banco). Só roda em banco marcado como local, e recusa se qualquer um dos IDs
-- já existir (sobra de execução interrompida: rode a remoção antes).

\set ON_ERROR_STOP 1
\if :{?e2e_token}
\else
  \echo 'e2e_token é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif
\if :{?e2e_dia}
\else
  \echo 'e2e_dia é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif

\o /dev/null
SELECT set_config('brizu.e2e_senha', encode(extensions.gen_random_bytes(24), 'hex'), false);
SELECT set_config('brizu.e2e_token', :'e2e_token', false);
SELECT set_config('brizu.e2e_dia', :'e2e_dia', false);
\o

DO $fixture$
DECLARE
  v_dona uuid := 'e2470000-0000-4000-8000-0000000000d1';
  v_recepcao uuid := 'e2470000-0000-4000-8000-0000000000e1';
  v_loja uuid := 'e2470000-0000-4000-8000-0000000000a0';
  v_prof uuid := 'e2470000-0000-4000-8000-0000000000a1';
  v_serv uuid := 'e2470000-0000-4000-8000-0000000000a2';
  v_cliente uuid := 'e2470000-0000-4000-8000-0000000000a3';
  v_outro uuid := 'e2470000-0000-4000-8000-0000000000a4';
  v_senha text := current_setting('brizu.e2e_senha');
  v_token text := current_setting('brizu.e2e_token');
  v_dia date := current_setting('brizu.e2e_dia')::date;
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_tz constant text := 'America/Sao_Paulo';
  v_hora time;
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database()
                       AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  IF length(v_senha) < 16 THEN
    RAISE EXCEPTION 'recusado: senha do e2e curta demais (mínimo 16)';
  END IF;
  IF v_token !~ '^[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'recusado: token da execução inválido (12 hex)';
  END IF;
  -- dia-alvo futuro e perto: o atendimento de origem e a série inteira no futuro
  IF v_dia <= v_hoje OR v_dia > v_hoje + 6 THEN
    RAISE EXCEPTION 'recusado: dia-alvo fora da janela (amanhã a hoje + 6)';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users
              WHERE id IN (v_dona, v_recepcao)
                 OR email IN ('e2e-repetir-dona@teste.invalid', 'e2e-repetir-recepcao@teste.invalid'))
     OR EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja OR slug = 'e2e-agenda-repetir') THEN
    RAISE EXCEPTION 'recusado: dados do e2e do Repetir já existem; rode scripts/e2e/remover-agenda-repetir.sql';
  END IF;

  PERFORM pg_temp.e2e_login_por_senha(v_dona, 'e2e-repetir-dona@teste.invalid', v_senha, true);
  PERFORM pg_temp.e2e_login_por_senha(v_recepcao, 'e2e-repetir-recepcao@teste.invalid', v_senha, true);

  INSERT INTO public.shops
    (ramos, id, owner_id, name, slug, business_type, address, city, state, phone,
     plan_status, marketplace_visible, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dona, 'CI E2E Repetir ' || v_token, 'e2e-agenda-repetir', 'barbearia',
          'Rua do E2E, 2470', 'Brasília', 'DF', '61900000001', 'active', false, true);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner'), (v_loja, v_recepcao, 'reception')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;
  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES (v_prof, v_loja, 'Profissional E2E Repetir', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_serv, v_loja, 'Corte E2E Repetir', 50, 30, true, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof, v_serv);
  INSERT INTO public.clients (id, shop_id, name, phone)
  VALUES (v_cliente, v_loja, 'Cliente E2E Repetir', '61900000002'),
         (v_outro, v_loja, 'Outro Cliente E2E Repetir', '61900000003');
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, time '08:00', time '20:00', false FROM generate_series(0, 6) d
  ON CONFLICT (shop_id, weekday) DO UPDATE
     SET opens_at = EXCLUDED.opens_at, closes_at = EXCLUDED.closes_at, closed = false;

  -- os dois atendimentos de origem (desktop às 10:00, celular às 15:00), com IDs
  -- fixos para a conferência do executor
  INSERT INTO public.appointments
    (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES
    ('e2470000-0000-4000-8000-0000000000c1', v_loja, v_prof, v_serv, v_cliente,
     (v_dia + time '10:00') AT TIME ZONE v_tz, (v_dia + time '10:30') AT TIME ZONE v_tz, 'confirmed', 50),
    ('e2470000-0000-4000-8000-0000000000c2', v_loja, v_prof, v_serv, v_cliente,
     (v_dia + time '15:00') AT TIME ZONE v_tz, (v_dia + time '15:30') AT TIME ZONE v_tz, 'confirmed', 50);

  -- + 14: feriado nacional da loja, o dia todo
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, reason)
  VALUES (v_loja, NULL, (v_dia + 14)::timestamp AT TIME ZONE v_tz, (v_dia + 15)::timestamp AT TIME ZONE v_tz,
          'feriado_nacional:' || (v_dia + 14)::text);
  FOREACH v_hora IN ARRAY ARRAY[time '10:00', time '15:00'] LOOP
    -- + 21: compromisso no Google no mesmo horário
    INSERT INTO public.calendar_busy_blocks (professional_id, start_time, end_time)
    VALUES (v_prof, ((v_dia + 21) + v_hora) AT TIME ZONE v_tz,
                    ((v_dia + 21) + v_hora + interval '1 hour') AT TIME ZONE v_tz);
    -- + 28: outro atendimento no mesmo horário
    INSERT INTO public.appointments
      (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
    VALUES (v_loja, v_prof, v_serv, v_outro, ((v_dia + 28) + v_hora) AT TIME ZONE v_tz,
            ((v_dia + 28) + v_hora + interval '30 minutes') AT TIME ZONE v_tz, 'confirmed', 50);
  END LOOP;

  RAISE NOTICE 'fixture do e2e do Repetir pronta (loja %)', v_loja;
END $fixture$;

-- a única saída: a senha, para o executor (que a guarda e não a imprime)
SELECT current_setting('brizu.e2e_senha');
RESET brizu.e2e_senha;
RESET brizu.e2e_token;
RESET brizu.e2e_dia;
