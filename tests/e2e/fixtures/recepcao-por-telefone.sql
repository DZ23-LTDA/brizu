-- Fixture do e2e da recepção que agenda por telefone (jornada J5 do G0-E2E): um
-- cliente NOVO liga, a recepção o cadastra e marca o horário.
--
-- Cria, com IDs FIXOS (e3b00000-…), sem tocar na semente do CI (ci-semente-*):
--   - a dona (sem login) e a recepção (e2e-telefone-recepcao), com login por senha;
--   - a loja T, na vitrine e pronta para agendar, aberta das 08:00 às 20:00 todos
--     os dias, um profissional e um serviço de 30 min a R$ 50. Sem clientes: o
--     cliente nasce pela tela.
-- Tudo sai no fim por scripts/e2e/remover-recepcao-por-telefone.sql, pelos IDs.
--
-- A senha é sorteada AQUI, no banco; a ÚNICA saída é a senha, lida pelo executor
-- (scripts/e2e/recepcao-por-telefone-banco-local.sh), que a guarda numa variável e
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
  v_dona uuid := 'e3b00000-0000-4000-8000-0000000000d1';
  v_recepcao uuid := 'e3b00000-0000-4000-8000-0000000000e1';
  v_loja uuid := 'e3b00000-0000-4000-8000-0000000000a0';
  v_prof uuid := 'e3b00000-0000-4000-8000-0000000000a1';
  v_serv uuid := 'e3b00000-0000-4000-8000-0000000000a2';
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
                 OR email IN ('e2e-telefone-dona@teste.invalid', 'e2e-telefone-recepcao@teste.invalid'))
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE id = v_loja OR slug = 'e2e-recepcao-por-telefone') THEN
    RAISE EXCEPTION 'recusado: dados do e2e da recepção já existem; rode scripts/e2e/remover-recepcao-por-telefone.sql';
  END IF;

  -- a dona só é owner_id da loja (sem senha); a recepção entra com a senha sorteada
  INSERT INTO auth.users (id, email, instance_id, aud, role, created_at, updated_at,
                          raw_app_meta_data, raw_user_meta_data, email_confirmed_at)
  VALUES (v_dona, 'e2e-telefone-dona@teste.invalid', '00000000-0000-0000-0000-000000000000',
          'authenticated', 'authenticated', now(), now(),
          '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now());
  PERFORM pg_temp.e2e_login_por_senha(v_recepcao, 'e2e-telefone-recepcao@teste.invalid', v_senha, true);

  INSERT INTO public.shops
    (ramos, id, owner_id, name, slug, business_type, address, city, state, phone,
     plan_status, marketplace_visible, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dona, 'CI E2E Telefone ' || v_token, 'e2e-recepcao-por-telefone', 'barbearia',
          'Rua do E2E, 600', 'Brasília', 'DF', '61900000041', 'active', true, true);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner'), (v_loja, v_recepcao, 'reception')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES (v_prof, v_loja, 'Profissional E2E Telefone', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_serv, v_loja, 'Corte E2E Telefone', 50, 30, true, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof, v_serv);

  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, time '08:00', time '20:00', false FROM generate_series(0, 6) d
  ON CONFLICT (shop_id, weekday) DO UPDATE
     SET opens_at = EXCLUDED.opens_at, closes_at = EXCLUDED.closes_at, closed = EXCLUDED.closed;

  IF NOT coalesce((SELECT ready FROM public.shop_ready_for_bookings(v_loja) LIMIT 1), false) THEN
    RAISE EXCEPTION 'a loja do e2e da recepção não ficou pronta para agendar: %',
      (SELECT missing FROM public.shop_ready_for_bookings(v_loja) LIMIT 1);
  END IF;

  RAISE NOTICE 'fixture do e2e da recepção pronta (loja %)', v_loja;
END $fixture$;

-- a única saída: a senha, para o executor (que a guarda e não a imprime)
SELECT current_setting('brizu.e2e_senha');
RESET brizu.e2e_senha;
RESET brizu.e2e_token;
