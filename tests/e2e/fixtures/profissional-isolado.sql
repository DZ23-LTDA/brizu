-- Fixture do e2e do profissional (jornada J4 do G0-E2E): o profissional vê só a
-- própria agenda e as próprias comissões, e o atendimento que conclui vira
-- comissão.
--
-- Cria, com IDs FIXOS (e3a00000-…), sem tocar na semente do CI (ci-semente-*):
--   - a dona (sem login) e dois profissionais da loja: o A (e2e-prof-a, com login
--     pela senha sorteada, comissão de 40%) e o colega B (e2e-prof-b, sem login);
--   - a loja P, na vitrine, aberta das 08:00 às 20:00 todos os dias, um serviço de
--     30 min a R$ 50 (sem comissão própria: vale a do profissional), um cliente
--     de cada um;
--   - hoje (o profissional não conclui antes do dia, 20261124003482): o
--     agendamento do A às 10:00 (confirmado) e o do B às 11:00
--     (confirmado), e uma comissão PENDENTE do B de R$ 33,33.
-- Tudo sai no fim por scripts/e2e/remover-profissional-isolado.sql, pelos IDs.
--
-- A senha é sorteada AQUI, no banco; a ÚNICA saída é a senha, lida pelo executor
-- (scripts/e2e/profissional-isolado-banco-local.sh), que a guarda numa variável e
-- não a imprime. O token da execução entra no nome da loja: o spec só segue se o
-- app mostrar esse nome. Só roda em banco marcado como local, e recusa se qualquer
-- um dos IDs já existir.

\set ON_ERROR_STOP 1
\if :{?e2e_token}
\else
  \echo 'e2e_token é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif

\o /dev/null
SELECT set_config('brizu.e2e_senha', encode(extensions.gen_random_bytes(24), 'hex'), false);
SELECT set_config('brizu.e2e_token', :'e2e_token', false);
\o

DO $fixture$
DECLARE
  v_dona uuid := 'e3a00000-0000-4000-8000-0000000000d1';
  v_prof_a_usuario uuid := 'e3a00000-0000-4000-8000-0000000000e1';
  v_prof_b_usuario uuid := 'e3a00000-0000-4000-8000-0000000000e2';
  v_loja uuid := 'e3a00000-0000-4000-8000-0000000000a0';
  v_prof uuid := 'e3a00000-0000-4000-8000-0000000000a1';
  v_prof_b uuid := 'e3a00000-0000-4000-8000-0000000000b1';
  v_serv uuid := 'e3a00000-0000-4000-8000-0000000000a2';
  v_cliente uuid := 'e3a00000-0000-4000-8000-0000000000a3';
  v_agendamento uuid := 'e3a00000-0000-4000-8000-0000000000a4';
  v_cliente_b uuid := 'e3a00000-0000-4000-8000-0000000000b3';
  v_agendamento_b uuid := 'e3a00000-0000-4000-8000-0000000000b4';
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_senha text := current_setting('brizu.e2e_senha');
  v_token text := current_setting('brizu.e2e_token');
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
  IF EXISTS (SELECT 1 FROM auth.users
              WHERE id IN (v_dona, v_prof_a_usuario, v_prof_b_usuario)
                 OR email IN ('e2e-prof-dona@teste.invalid', 'e2e-prof-a@teste.invalid',
                              'e2e-prof-b@teste.invalid'))
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE id = v_loja OR slug = 'e2e-profissional-isolado') THEN
    RAISE EXCEPTION 'recusado: dados do e2e do profissional já existem; rode scripts/e2e/remover-profissional-isolado.sql';
  END IF;

  -- a dona e o colega B existem sem login; só o profissional A entra (senha sorteada)
  INSERT INTO auth.users (id, email, instance_id, aud, role, created_at, updated_at,
                          raw_app_meta_data, raw_user_meta_data, email_confirmed_at)
  VALUES (v_dona, 'e2e-prof-dona@teste.invalid', '00000000-0000-0000-0000-000000000000',
          'authenticated', 'authenticated', now(), now(),
          '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now()),
         (v_prof_b_usuario, 'e2e-prof-b@teste.invalid', '00000000-0000-0000-0000-000000000000',
          'authenticated', 'authenticated', now(), now(),
          '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now());
  PERFORM pg_temp.e2e_login_por_senha(v_prof_a_usuario, 'e2e-prof-a@teste.invalid', v_senha, true);

  INSERT INTO public.shops
    (ramos, id, owner_id, name, slug, business_type, address, city, state, phone,
     plan_status, marketplace_visible, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dona, 'CI E2E Profissional ' || v_token, 'e2e-profissional-isolado', 'barbearia',
          'Rua do E2E, 800', 'Brasília', 'DF', '61900000061', 'active', true, true);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner'), (v_loja, v_prof_a_usuario, 'professional'),
         (v_loja, v_prof_b_usuario, 'professional')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct)
  VALUES (v_prof, v_loja, 'Profissional E2E A', v_prof_a_usuario, true, 40),
         (v_prof_b, v_loja, 'Profissional E2E Colega', v_prof_b_usuario, true, 30);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_serv, v_loja, 'Corte E2E Profissional', 50, 30, true, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof, v_serv), (v_loja, v_prof_b, v_serv);
  INSERT INTO public.clients (id, shop_id, name, phone)
  VALUES (v_cliente, v_loja, 'Cliente E2E Meu', '61900000062'),
         (v_cliente_b, v_loja, 'Cliente E2E Do Colega', '61900000063');

  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, time '08:00', time '20:00', false FROM generate_series(0, 6) d
  ON CONFLICT (shop_id, weekday) DO UPDATE
     SET opens_at = EXCLUDED.opens_at, closes_at = EXCLUDED.closes_at, closed = EXCLUDED.closed;

  INSERT INTO public.appointments
    (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_agendamento, v_loja, v_prof, v_serv, v_cliente,
          (v_hoje + time '10:00') AT TIME ZONE 'America/Sao_Paulo',
          (v_hoje + time '10:30') AT TIME ZONE 'America/Sao_Paulo', 'confirmed', 50),
         (v_agendamento_b, v_loja, v_prof_b, v_serv, v_cliente_b,
          (v_hoje + time '11:00') AT TIME ZONE 'America/Sao_Paulo',
          (v_hoje + time '11:30') AT TIME ZONE 'America/Sao_Paulo', 'confirmed', 50);
  -- a comissão do colega, que o A não pode ver
  INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status)
  VALUES (v_loja, v_prof_b, v_agendamento_b, 33.33, 'pending');

  RAISE NOTICE 'fixture do e2e do profissional pronta (loja %)', v_loja;
END $fixture$;

-- a única saída: a senha, para o executor (que a guarda e não a imprime)
SELECT current_setting('brizu.e2e_senha');
RESET brizu.e2e_senha;
RESET brizu.e2e_token;
