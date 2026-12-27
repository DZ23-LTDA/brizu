-- Fixture do e2e da loja em modo de leitura (jornada J7 do G0-E2E): a assinatura
-- cancelada deixa a loja só leitura (private.brizu_plano_acesso: RESTRICTED).
--
-- Cria, com IDs FIXOS (e3c00000-…), sem tocar na semente do CI (ci-semente-*):
--   - a dona e a recepção, as duas com login pela MESMA senha sorteada;
--   - a loja L, na vitrine, com plan_status 'canceled' (modo de leitura), aberta
--     das 08:00 às 20:00 todos os dias, um profissional, um serviço de 30 min a
--     R$ 50, um cliente e um agendamento PENDENTE de amanhã às 10:00.
-- Tudo sai no fim por scripts/e2e/remover-loja-somente-leitura.sql, pelos IDs.
--
-- A senha é sorteada AQUI, no banco; a ÚNICA saída é a senha, lida pelo executor
-- (scripts/e2e/loja-somente-leitura-banco-local.sh), que a guarda numa variável e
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
  v_dona uuid := 'e3c00000-0000-4000-8000-0000000000d1';
  v_recepcao uuid := 'e3c00000-0000-4000-8000-0000000000e1';
  v_loja uuid := 'e3c00000-0000-4000-8000-0000000000a0';
  v_prof uuid := 'e3c00000-0000-4000-8000-0000000000a1';
  v_serv uuid := 'e3c00000-0000-4000-8000-0000000000a2';
  v_cliente uuid := 'e3c00000-0000-4000-8000-0000000000a3';
  v_agendamento uuid := 'e3c00000-0000-4000-8000-0000000000a4';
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
              WHERE id IN (v_dona, v_recepcao)
                 OR email IN ('e2e-leitura-dona@teste.invalid', 'e2e-leitura-recepcao@teste.invalid'))
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE id = v_loja OR slug = 'e2e-loja-somente-leitura') THEN
    RAISE EXCEPTION 'recusado: dados do e2e da loja só leitura já existem; rode scripts/e2e/remover-loja-somente-leitura.sql';
  END IF;

  -- a dona e a recepção entram com a senha sorteada
  PERFORM pg_temp.e2e_login_por_senha(v_dona, 'e2e-leitura-dona@teste.invalid', v_senha, true);
  PERFORM pg_temp.e2e_login_por_senha(v_recepcao, 'e2e-leitura-recepcao@teste.invalid', v_senha, true);

  INSERT INTO public.shops
    (ramos, id, owner_id, name, slug, business_type, address, city, state, phone,
     plan_status, marketplace_visible, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dona, 'CI E2E Leitura ' || v_token, 'e2e-loja-somente-leitura', 'barbearia',
          'Rua do E2E, 700', 'Brasília', 'DF', '61900000051', 'canceled', true, true);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner'), (v_loja, v_recepcao, 'reception')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES (v_prof, v_loja, 'Profissional E2E Leitura', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_serv, v_loja, 'Corte E2E Leitura', 50, 30, true, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof, v_serv);
  INSERT INTO public.clients (id, shop_id, name, phone)
  VALUES (v_cliente, v_loja, 'Cliente E2E Leitura', '61900000052');

  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, time '08:00', time '20:00', false FROM generate_series(0, 6) d
  ON CONFLICT (shop_id, weekday) DO UPDATE
     SET opens_at = EXCLUDED.opens_at, closes_at = EXCLUDED.closes_at, closed = EXCLUDED.closed;

  INSERT INTO public.appointments
    (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_agendamento, v_loja, v_prof, v_serv, v_cliente,
          (v_amanha + time '10:00') AT TIME ZONE 'America/Sao_Paulo',
          (v_amanha + time '10:30') AT TIME ZONE 'America/Sao_Paulo', 'pending', 50);

  -- a premissa do e2e: a loja está mesmo em modo de leitura
  IF (SELECT access FROM private.brizu_plano_acesso(v_loja)) IS DISTINCT FROM 'RESTRICTED' THEN
    RAISE EXCEPTION 'a loja do e2e da loja só leitura não ficou em modo de leitura';
  END IF;

  RAISE NOTICE 'fixture do e2e da loja só leitura pronta (loja %)', v_loja;
END $fixture$;

-- a única saída: a senha, para o executor (que a guarda e não a imprime)
SELECT current_setting('brizu.e2e_senha');
RESET brizu.e2e_senha;
RESET brizu.e2e_token;
