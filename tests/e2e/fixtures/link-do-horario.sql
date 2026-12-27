-- Fixture do e2e do link do horário (jornada J2 do G0-E2E): remarcar e cancelar
-- pelo link, de verdade (o servidor grava; nada é simulado no navegador).
--
-- Cria, com IDs FIXOS (e3e00000-…), sem tocar na semente do CI (ci-semente-*):
--   - a dona da loja (sem login: o cliente do link não entra no painel);
--   - a loja L, aberta das 08:00 às 20:00 todos os dias, um profissional, um
--     serviço de 30 min a R$ 50 e um cliente (sem conta);
--   - um agendamento CONFIRMADO no 1º dia-alvo às 10:00 (fuso da loja);
--   - o link do horário desse agendamento: o executor sorteia o token e passa só
--     o HASH (sha-256), gravado por public.brizu_criar_link_do_horario.
-- Tudo sai no fim por scripts/e2e/remover-link-do-horario.sql, pelos mesmos IDs.
--
-- O token da execução entra no nome da loja: o spec só segue se o link mostrar
-- esse nome (prova de que lê ESTE banco). Só roda em banco marcado como local, e
-- recusa se qualquer um dos IDs já existir. Sem saída além do aviso.

\set ON_ERROR_STOP 1
\if :{?e2e_token}
\else
  \echo 'e2e_token é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif
\if :{?e2e_dia1}
\else
  \echo 'e2e_dia1 é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif
\if :{?e2e_hash}
\else
  \echo 'e2e_hash é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif

\o /dev/null
SELECT set_config('brizu.e2e_token', :'e2e_token', false);
SELECT set_config('brizu.e2e_dia1', :'e2e_dia1', false);
SELECT set_config('brizu.e2e_hash', :'e2e_hash', false);
\o

DO $fixture$
DECLARE
  v_dona uuid := 'e3e00000-0000-4000-8000-0000000000d1';
  v_loja uuid := 'e3e00000-0000-4000-8000-0000000000a0';
  v_prof uuid := 'e3e00000-0000-4000-8000-0000000000a1';
  v_serv uuid := 'e3e00000-0000-4000-8000-0000000000a2';
  v_cliente uuid := 'e3e00000-0000-4000-8000-0000000000a3';
  v_agendamento uuid := 'e3e00000-0000-4000-8000-0000000000a4';
  v_token text := current_setting('brizu.e2e_token');
  v_dia date := current_setting('brizu.e2e_dia1')::date;
  v_hash text := current_setting('brizu.e2e_hash');
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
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
  IF v_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'recusado: hash do link inválido (sha-256 em hex)';
  END IF;
  IF v_dia <= v_hoje OR v_dia > v_hoje + 6 THEN
    RAISE EXCEPTION 'recusado: dia-alvo fora da janela (amanhã a hoje + 6)';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users
              WHERE id = v_dona OR email = 'e2e-link-dona@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE id = v_loja OR slug = 'e2e-link-do-horario') THEN
    RAISE EXCEPTION 'recusado: dados do e2e do link já existem; rode scripts/e2e/remover-link-do-horario.sql';
  END IF;

  -- a dona só existe para ser owner_id da loja (sem senha: ninguém entra com ela)
  INSERT INTO auth.users (id, email, instance_id, aud, role, created_at, updated_at,
                          raw_app_meta_data, raw_user_meta_data, email_confirmed_at)
  VALUES (v_dona, 'e2e-link-dona@teste.invalid', '00000000-0000-0000-0000-000000000000',
          'authenticated', 'authenticated', now(), now(),
          '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now());

  INSERT INTO public.shops
    (ramos, id, owner_id, name, slug, business_type, address, city, state, phone,
     plan_status, marketplace_visible, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dona, 'CI E2E Link ' || v_token, 'e2e-link-do-horario', 'barbearia',
          'Rua do E2E, 400', 'Brasília', 'DF', '61900000021', 'active', false, true);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES (v_prof, v_loja, 'Profissional E2E Link', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_serv, v_loja, 'Corte E2E Link', 50, 30, true, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof, v_serv);
  INSERT INTO public.clients (id, shop_id, name, phone)
  VALUES (v_cliente, v_loja, 'Cliente E2E Link', '61900000022');

  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, time '08:00', time '20:00', false FROM generate_series(0, 6) d
  ON CONFLICT (shop_id, weekday) DO UPDATE
     SET opens_at = EXCLUDED.opens_at, closes_at = EXCLUDED.closes_at, closed = EXCLUDED.closed;

  INSERT INTO public.appointments
    (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_agendamento, v_loja, v_prof, v_serv, v_cliente,
          (v_dia + time '10:00') AT TIME ZONE 'America/Sao_Paulo',
          (v_dia + time '10:30') AT TIME ZONE 'America/Sao_Paulo',
          'confirmed', 50);

  -- o link: só o hash vai ao banco (o token fica com o executor)
  IF NOT public.brizu_criar_link_do_horario(v_agendamento, v_hash) THEN
    RAISE EXCEPTION 'o link do horário não foi criado';
  END IF;

  -- segundo horário, com sinal pago on-line: o link dele sai do token da execução
  -- (o spec monta a mesma chave), para o executor não precisar de outro segredo
  INSERT INTO public.appointments
    (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES ('e3e00000-0000-4000-8000-0000000000a5', v_loja, v_prof, v_serv, v_cliente,
          (v_dia + time '17:00') AT TIME ZONE 'America/Sao_Paulo',
          (v_dia + time '17:30') AT TIME ZONE 'America/Sao_Paulo',
          'confirmed', 50);
  INSERT INTO public.customer_payments (shop_id, appointment_id, amount_cents, method, provider, status)
  VALUES (v_loja, 'e3e00000-0000-4000-8000-0000000000a5', 2000, 'PIX', 'WOOVI', 'PAID');
  IF NOT public.brizu_criar_link_do_horario(
       'e3e00000-0000-4000-8000-0000000000a5',
       encode(sha256(convert_to('e2e-sinal-pago-link-' || v_token, 'UTF8')), 'hex')) THEN
    RAISE EXCEPTION 'o link do horário com sinal não foi criado';
  END IF;

  -- terceiro horário, com o pagamento contestado no cartão
  INSERT INTO public.appointments
    (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES ('e3e00000-0000-4000-8000-0000000000a6', v_loja, v_prof, v_serv, v_cliente,
          (v_dia + time '18:00') AT TIME ZONE 'America/Sao_Paulo',
          (v_dia + time '18:30') AT TIME ZONE 'America/Sao_Paulo',
          'confirmed', 50);
  INSERT INTO public.customer_payments (shop_id, appointment_id, amount_cents, method, provider, status)
  VALUES (v_loja, 'e3e00000-0000-4000-8000-0000000000a6', 2000, 'PIX', 'WOOVI', 'CHARGEBACK');
  IF NOT public.brizu_criar_link_do_horario(
       'e3e00000-0000-4000-8000-0000000000a6',
       encode(sha256(convert_to('e2e-contestado-link-' || v_token, 'UTF8')), 'hex')) THEN
    RAISE EXCEPTION 'o link do horário contestado não foi criado';
  END IF;

  RAISE NOTICE 'fixture do e2e do link pronta (loja %)', v_loja;
END $fixture$;

RESET brizu.e2e_token;
RESET brizu.e2e_dia1;
RESET brizu.e2e_hash;
