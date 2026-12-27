-- Fixture do e2e da operação da dona (jornada J3 do G0-E2E): confirmar, check-in,
-- concluir, comanda e caixa.
--
-- Cria, com IDs FIXOS (e3d00000-…), tudo o que o spec usa, sem tocar na semente
-- do CI (ci-semente-*):
--   - a dona (e2e-operacao-dona), com login por senha;
--   - a loja O (owner: a dona), um profissional, um serviço de 30 min a R$ 50 e um
--     cliente;
--   - um agendamento PENDENTE de hoje (no fuso da loja) na hora cheia que o
--     executor passa em e2e_hora (a hora atual: Hoje e a Agenda listam o dia
--     inteiro, e a mudança de status não tem regra de horário), a R$ 50, que a
--     dona confirma, recebe, conclui e cobra.
-- Sem caixa aberto e sem comanda: o spec abre o caixa e a comanda pela tela.
-- Tudo sai no fim por scripts/e2e/remover-operacao-da-dona.sql, pelos mesmos IDs.
--
-- A senha é sorteada AQUI, no banco; a ÚNICA saída é a senha, lida pelo executor
-- (scripts/e2e/operacao-da-dona-banco-local.sh), que a guarda numa variável e não a
-- imprime. O token da execução entra no nome da loja: o spec só segue se o app
-- mostrar esse nome (prova de que lê ESTE banco). Só roda em banco marcado como
-- local, e recusa se qualquer um dos IDs já existir (sobra de execução
-- interrompida: rode a remoção antes).

\set ON_ERROR_STOP 1
\if :{?e2e_token}
\else
  \echo 'e2e_token é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif
\if :{?e2e_hora}
\else
  \echo 'e2e_hora é obrigatória; a fixture não foi aplicada'
  \quit 3
\endif

\o /dev/null
SELECT set_config('brizu.e2e_senha', encode(extensions.gen_random_bytes(24), 'hex'), false);
SELECT set_config('brizu.e2e_token', :'e2e_token', false);
SELECT set_config('brizu.e2e_hora', :'e2e_hora', false);
\o

DO $fixture$
DECLARE
  v_dona uuid := 'e3d00000-0000-4000-8000-0000000000d1';
  v_loja uuid := 'e3d00000-0000-4000-8000-0000000000a0';
  v_prof uuid := 'e3d00000-0000-4000-8000-0000000000a1';
  v_serv uuid := 'e3d00000-0000-4000-8000-0000000000a2';
  v_cliente uuid := 'e3d00000-0000-4000-8000-0000000000a3';
  v_agendamento uuid := 'e3d00000-0000-4000-8000-0000000000a4';
  v_senha text := current_setting('brizu.e2e_senha');
  v_token text := current_setting('brizu.e2e_token');
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_hora text := current_setting('brizu.e2e_hora');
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
  IF v_hora !~ '^([01][0-9]|2[0-3]):00$' THEN
    RAISE EXCEPTION 'recusado: e2e_hora inválida (HH:00)';
  END IF;
  -- nada desta fixture pode existir antes: a remoção apaga pelos mesmos IDs e
  -- não pode levar dado de outra origem junto
  IF EXISTS (SELECT 1 FROM auth.users
              WHERE id = v_dona OR email = 'e2e-operacao-dona@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE id = v_loja OR slug = 'e2e-operacao-da-dona') THEN
    RAISE EXCEPTION 'recusado: dados do e2e da operação já existem; rode scripts/e2e/remover-operacao-da-dona.sql';
  END IF;

  -- login por senha (o trecho comum tests/e2e/fixtures/login-por-senha.sql,
  -- enviado antes desta fixture)
  PERFORM pg_temp.e2e_login_por_senha(v_dona, 'e2e-operacao-dona@teste.invalid', v_senha, true);

  INSERT INTO public.shops
    (ramos, id, owner_id, name, slug, business_type, address, city, state, phone,
     plan_status, marketplace_visible, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dona, 'CI E2E Operacao ' || v_token, 'e2e-operacao-da-dona', 'barbearia',
          'Rua do E2E, 300', 'Brasília', 'DF', '61900000011', 'active', false, true);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  INSERT INTO public.professionals (id, shop_id, name, active)
  VALUES (v_prof, v_loja, 'Profissional E2E Operacao', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_serv, v_loja, 'Corte E2E Operacao', 50, 30, true, true);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_prof, v_serv);
  INSERT INTO public.clients (id, shop_id, name, phone)
  VALUES (v_cliente, v_loja, 'Cliente E2E Operacao', '61900000012');

  -- aberta o dia todo, todos os dias (o agendamento não cai fora do expediente)
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, time '00:00', time '23:59', false FROM generate_series(0, 6) d
  ON CONFLICT (shop_id, weekday) DO UPDATE
     SET opens_at = EXCLUDED.opens_at, closes_at = EXCLUDED.closes_at, closed = EXCLUDED.closed;

  INSERT INTO public.appointments
    (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_agendamento, v_loja, v_prof, v_serv, v_cliente,
          (v_hoje + v_hora::time) AT TIME ZONE 'America/Sao_Paulo',
          (v_hoje + v_hora::time + interval '30 minutes') AT TIME ZONE 'America/Sao_Paulo',
          'pending', 50);

  RAISE NOTICE 'fixture do e2e da operação pronta (loja %)', v_loja;
END $fixture$;

-- a única saída: a senha, para o executor (que a guarda e não a imprime)
SELECT current_setting('brizu.e2e_senha');
RESET brizu.e2e_senha;
RESET brizu.e2e_token;
RESET brizu.e2e_hora;
