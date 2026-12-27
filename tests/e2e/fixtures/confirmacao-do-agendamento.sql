-- Fixture do e2e da confirmação do agendamento (jornada J1 do G0-E2E): o visitante
-- agenda pelo /agendar e a confirmação sai por WhatsApp.
--
-- Cria, com IDs FIXOS (e3f00000-…), sem tocar na semente do CI (ci-semente-*):
--   - a dona da loja (sem login: ninguém entra no painel neste e2e);
--   - a loja C, na vitrine e pronta para agendar, aberta das 08:00 às 20:00 todos
--     os dias, ligada à instância "dz23_e3f000000000400080000000" da Evolution SIMULADA
--     (scripts/e2e/evolution-simulada.mjs: nada sai para o WhatsApp de verdade);
--   - um profissional e um serviço de 30 min a R$ 50.
-- O cliente nasce pela tela (o visitante agenda com nome e telefone).
-- Tudo sai no fim por scripts/e2e/remover-confirmacao-do-agendamento.sql, pelos IDs.
--
-- O token da execução entra no nome da loja: o spec só segue se o /agendar mostrar
-- esse nome (prova de que lê ESTE banco), e a confirmação tem de citá-lo. Só roda
-- em banco marcado como local, e recusa se qualquer um dos IDs já existir.

\set ON_ERROR_STOP 1
\if :{?e2e_token}
\else
  \echo 'e2e_token é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif

\o /dev/null
SELECT set_config('brizu.e2e_token', :'e2e_token', false);
\o

DO $fixture$
DECLARE
  v_dona uuid := 'e3f00000-0000-4000-8000-0000000000d1';
  v_loja uuid := 'e3f00000-0000-4000-8000-0000000000a0';
  v_prof uuid := 'e3f00000-0000-4000-8000-0000000000a1';
  v_serv uuid := 'e3f00000-0000-4000-8000-0000000000a2';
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
  IF v_token !~ '^[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'recusado: token da execução inválido (12 hex)';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users
              WHERE id = v_dona OR email = 'e2e-confirmacao-dona@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE id = v_loja OR slug = 'e2e-confirmacao-do-agendamento'
                    OR whatsapp_instance_name = 'dz23_e3f000000000400080000000') THEN
    RAISE EXCEPTION 'recusado: dados do e2e da confirmação já existem; rode scripts/e2e/remover-confirmacao-do-agendamento.sql';
  END IF;

  -- a dona só existe para ser owner_id da loja (sem senha: ninguém entra com ela)
  INSERT INTO auth.users (id, email, instance_id, aud, role, created_at, updated_at,
                          raw_app_meta_data, raw_user_meta_data, email_confirmed_at)
  VALUES (v_dona, 'e2e-confirmacao-dona@teste.invalid', '00000000-0000-0000-0000-000000000000',
          'authenticated', 'authenticated', now(), now(),
          '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now());

  INSERT INTO public.shops
    (ramos, id, owner_id, name, slug, business_type, address, city, state, phone,
     plan_status, marketplace_visible, bookings_enabled,
     active_whatsapp_provider, whatsapp_instance_name, whatsapp_status)
  VALUES (ARRAY['barbearia'], v_loja, v_dona, 'CI E2E Confirmacao ' || v_token, 'e2e-confirmacao-do-agendamento',
          'barbearia', 'Rua do E2E, 500', 'Brasília', 'DF', '61900000031', 'active', true, true,
          'evolution', 'dz23_e3f000000000400080000000', 'connected');
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES (v_prof, v_loja, 'Profissional E2E Confirmacao', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_serv, v_loja, 'Corte E2E Confirmacao', 50, 30, true, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof, v_serv);

  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, time '08:00', time '20:00', false FROM generate_series(0, 6) d
  ON CONFLICT (shop_id, weekday) DO UPDATE
     SET opens_at = EXCLUDED.opens_at, closes_at = EXCLUDED.closes_at, closed = EXCLUDED.closed;

  IF NOT coalesce((SELECT ready FROM public.shop_ready_for_bookings(v_loja) LIMIT 1), false) THEN
    RAISE EXCEPTION 'a loja do e2e da confirmação não ficou pronta para agendar: %',
      (SELECT missing FROM public.shop_ready_for_bookings(v_loja) LIMIT 1);
  END IF;

  RAISE NOTICE 'fixture do e2e da confirmação pronta (loja %)', v_loja;
END $fixture$;

RESET brizu.e2e_token;
