-- Fixture do e2e do pago e do estorno da cobrança online (jornada J6-B do G0-E2E,
-- A2: o webhook assinado localmente consulta a Stripe SIMULADA local, nunca a de
-- verdade): a cobrança pendente que vira PAID e, depois, REFUNDED.
--
-- Cria, com IDs FIXOS (e3800000-…), sem tocar na semente do CI (ci-semente-*):
--   - a dona (e2e-pagpago-dona, com login pela senha sorteada) e a loja G, na
--     vitrine, com um profissional, um serviço de 30 min a R$ 50 e um cliente;
--   - amanhã às 10:00, um agendamento aguardando (pending) do cliente;
--   - a cobrança online desse agendamento em customer_payments: Stripe, cartão,
--     R$ 50 (5000 centavos), PENDING, com a sessão de Checkout
--     cs_test_e2epago_<token> (a do evento que o executor assina) e a conta de
--     destino acct_e2epago_local (nenhuma conta real: só a Stripe simulada local
--     a conhece). A reserva do estorno entra depois, pelo executor, no papel do
--     botão "Estornar" do painel (fora deste e2e).
-- Tudo sai no fim por scripts/e2e/remover-pagamento-pago-estorno.sql, pelos IDs.
--
-- A senha é sorteada AQUI, no banco; a ÚNICA saída é a senha, lida pelo executor
-- (scripts/e2e/pagamento-pago-estorno-banco-local.sh), que a guarda numa variável e não
-- a imprime. O token da execução entra no nome da loja e no ID da sessão. Só roda
-- em banco marcado como local, e recusa se qualquer um dos IDs já existir.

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
  v_dona uuid := 'e3800000-0000-4000-8000-0000000000d1';
  v_loja uuid := 'e3800000-0000-4000-8000-0000000000a0';
  v_prof uuid := 'e3800000-0000-4000-8000-0000000000a1';
  v_serv uuid := 'e3800000-0000-4000-8000-0000000000a2';
  v_cliente uuid := 'e3800000-0000-4000-8000-0000000000a3';
  v_agendamento uuid := 'e3800000-0000-4000-8000-0000000000a4';
  v_pagamento uuid := 'e3800000-0000-4000-8000-0000000000c1';
  v_amanha date := (now() AT TIME ZONE 'America/Sao_Paulo')::date + 1;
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
              WHERE id = v_dona OR email = 'e2e-pagpago-dona@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE id = v_loja OR slug = 'e2e-pagamento-pago')
     OR EXISTS (SELECT 1 FROM public.customer_payments WHERE id = v_pagamento) THEN
    RAISE EXCEPTION 'recusado: dados do e2e do pago e do estorno já existem; rode scripts/e2e/remover-pagamento-pago-estorno.sql';
  END IF;

  PERFORM pg_temp.e2e_login_por_senha(v_dona, 'e2e-pagpago-dona@teste.invalid', v_senha, true);

  INSERT INTO public.shops
    (ramos, id, owner_id, name, slug, business_type, address, city, state, phone,
     plan_status, marketplace_visible, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dona, 'CI E2E Pago ' || v_token, 'e2e-pagamento-pago', 'barbearia',
          'Rua do E2E, 910', 'Brasília', 'DF', '61900000081', 'active', true, true);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES (v_prof, v_loja, 'Profissional E2E Pago', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_serv, v_loja, 'Corte E2E Pago', 50, 30, true, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof, v_serv);
  INSERT INTO public.clients (id, shop_id, name, phone)
  VALUES (v_cliente, v_loja, 'Cliente E2E Pago', '61900000082');

  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, time '08:00', time '20:00', false FROM generate_series(0, 6) d
  ON CONFLICT (shop_id, weekday) DO UPDATE
     SET opens_at = EXCLUDED.opens_at, closes_at = EXCLUDED.closes_at, closed = EXCLUDED.closed;

  INSERT INTO public.appointments
    (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_agendamento, v_loja, v_prof, v_serv, v_cliente,
          (v_amanha + time '10:00') AT TIME ZONE 'America/Sao_Paulo',
          (v_amanha + time '10:30') AT TIME ZONE 'America/Sao_Paulo', 'pending', 50);

  -- a cobrança online do agendamento, aguardando o Checkout
  INSERT INTO public.customer_payments
    (id, shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
     method, status, provider, provider_checkout_session_id, stripe_destination_account)
  VALUES (v_pagamento, v_loja, v_agendamento, v_cliente, 'Cliente E2E Pago',
          'Corte E2E Pago', 5000, 'CARD', 'PENDING', 'STRIPE',
          'cs_test_e2epago_' || v_token, 'acct_e2epago_local');

  RAISE NOTICE 'fixture do e2e do pago e do estorno pronta (loja %)', v_loja;
END $fixture$;

-- a única saída: a senha, para o executor (que a guarda e não a imprime)
SELECT current_setting('brizu.e2e_senha');
RESET brizu.e2e_senha;
RESET brizu.e2e_token;
