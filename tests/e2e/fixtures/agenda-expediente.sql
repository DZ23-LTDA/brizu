-- Fixture do e2e da agenda (F26: expediente, Google e o caminho por papel no aviso).
--
-- Cria, com IDs FIXOS (e2a00000-…), tudo o que o spec usa, sem tocar na semente
-- do CI (ci-semente-*):
--   - a dona E (e2e-agenda-dona) e a recepção R (e2e-agenda-recepcao);
--   - a loja H, com horário (08:00–20:00, menos o dia da semana do 3º dia-alvo,
--     fechado: o encaixe em dia fechado pela Semana), e a loja S, sem horário
--     (os 7 dias fechados, como a loja nova antes de a dona salvar o expediente);
--   - em cada loja: a dona como owner e a recepção como reception, um
--     profissional, um serviço de 30 min a R$ 50 e um cliente;
--   - na loja H, compromissos do Google (calendar_busy_blocks) às 14:00 e às
--     21:00 nos dois dias-alvo (um por tamanho de tela).
-- Tudo sai no fim por scripts/e2e/remover-agenda-expediente.sql, pelos mesmos IDs.
--
-- A senha é sorteada AQUI, no banco: nenhum comando a leva como texto. A ÚNICA
-- saída é a senha, lida pelo executor (scripts/e2e/agenda-expediente-banco-local.sh),
-- que a guarda numa variável e não a imprime. O token da execução entra no nome
-- das duas lojas: o spec só segue se o app mostrar esse nome (prova de que lê
-- ESTE banco). Só roda em banco marcado como local, e recusa se qualquer um dos
-- IDs já existir (sobra de execução interrompida: rode a remoção antes).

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
\if :{?e2e_dia2}
\else
  \echo 'e2e_dia2 é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif
\if :{?e2e_dia3}
\else
  \echo 'e2e_dia3 é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif

\o /dev/null
SELECT set_config('brizu.e2e_senha', encode(extensions.gen_random_bytes(24), 'hex'), false);
SELECT set_config('brizu.e2e_token', :'e2e_token', false);
SELECT set_config('brizu.e2e_dia1', :'e2e_dia1', false);
SELECT set_config('brizu.e2e_dia2', :'e2e_dia2', false);
SELECT set_config('brizu.e2e_dia3', :'e2e_dia3', false);
\o

DO $fixture$
DECLARE
  v_dona uuid := 'e2a00000-0000-4000-8000-0000000000d1';
  v_recepcao uuid := 'e2a00000-0000-4000-8000-0000000000e1';
  v_loja_h uuid := 'e2a00000-0000-4000-8000-0000000000a0';
  v_loja_s uuid := 'e2a00000-0000-4000-8000-0000000000b0';
  v_senha text := current_setting('brizu.e2e_senha');
  v_token text := current_setting('brizu.e2e_token');
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_dia date;
  v_loja record;
  v_u record;
  v_prof_h uuid;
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
  -- três dias-alvo futuros, em dias da semana distintos (desktop e celular não
  -- disputam horário; o 3º é o dia fechado da loja H)
  IF current_setting('brizu.e2e_dia1')::date <= v_hoje
     OR current_setting('brizu.e2e_dia2')::date <= v_hoje
     OR current_setting('brizu.e2e_dia3')::date <= v_hoje
     OR current_setting('brizu.e2e_dia1')::date > v_hoje + 6
     OR current_setting('brizu.e2e_dia2')::date > v_hoje + 6
     OR current_setting('brizu.e2e_dia3')::date > v_hoje + 6
     OR (SELECT count(DISTINCT extract(dow FROM d::date))
           FROM unnest(ARRAY[current_setting('brizu.e2e_dia1'), current_setting('brizu.e2e_dia2'),
                             current_setting('brizu.e2e_dia3')]) d) <> 3 THEN
    RAISE EXCEPTION 'recusado: dias-alvo fora da janela (amanhã a hoje + 6) ou no mesmo dia da semana';
  END IF;
  -- nada desta fixture pode existir antes: a remoção apaga pelos mesmos IDs e
  -- não pode levar dado de outra origem junto
  IF EXISTS (SELECT 1 FROM auth.users
              WHERE id IN (v_dona, v_recepcao)
                 OR email IN ('e2e-agenda-dona@teste.invalid',
                              'e2e-agenda-recepcao@teste.invalid'))
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE id IN (v_loja_h, v_loja_s)
                    OR slug IN ('e2e-agenda-com-horario', 'e2e-agenda-sem-horario')) THEN
    RAISE EXCEPTION 'recusado: dados do e2e da agenda já existem; rode scripts/e2e/remover-agenda-expediente.sql';
  END IF;

  -- login por senha (colunas de token como string vazia e a identidade "email":
  -- sem isso o GoTrue devolve 500; ver fixtures/agendamento-cliente-e-dona.sql)
  FOR v_u IN SELECT * FROM (VALUES (v_dona, 'e2e-agenda-dona@teste.invalid'),
                                   (v_recepcao, 'e2e-agenda-recepcao@teste.invalid')) AS t(id, email)
  LOOP
    INSERT INTO auth.users (id, email, instance_id, aud, role, encrypted_password,
                            email_confirmed_at, created_at, updated_at,
                            confirmation_token, recovery_token, email_change_token_new,
                            email_change, email_change_token_current, phone_change,
                            phone_change_token, reauthentication_token,
                            raw_app_meta_data, raw_user_meta_data)
    VALUES (v_u.id, v_u.email, '00000000-0000-0000-0000-000000000000', 'authenticated',
            'authenticated', extensions.crypt(v_senha, extensions.gen_salt('bf')),
            now(), now(), now(), '', '', '', '', '', '', '', '',
            '{"provider":"email","providers":["email"]}'::jsonb,
            '{"email_verified":true}'::jsonb);
    INSERT INTO auth.identities (id, provider_id, user_id, identity_data, provider,
                                 last_sign_in_at, created_at, updated_at)
    VALUES (gen_random_uuid(), v_u.id::text, v_u.id,
            jsonb_build_object('sub', v_u.id::text, 'email', v_u.email,
                               'email_verified', true, 'phone_verified', false),
            'email', now(), now(), now());
  END LOOP;

  FOR v_loja IN
    SELECT * FROM (VALUES
      (v_loja_h, 'CI E2E Agenda Com Horario ' || v_token, 'e2e-agenda-com-horario', true,
       'e2a00000-0000-4000-8000-0000000000a1'::uuid, 'e2a00000-0000-4000-8000-0000000000a2'::uuid,
       'e2a00000-0000-4000-8000-0000000000a3'::uuid),
      (v_loja_s, 'CI E2E Agenda Sem Horario ' || v_token, 'e2e-agenda-sem-horario', false,
       'e2a00000-0000-4000-8000-0000000000b1'::uuid, 'e2a00000-0000-4000-8000-0000000000b2'::uuid,
       'e2a00000-0000-4000-8000-0000000000b3'::uuid)
    ) AS t(id, nome, slug, com_horario, prof, serv, cliente)
  LOOP
    INSERT INTO public.shops
      (id, owner_id, name, slug, business_type, address, city, state, phone,
       plan_status, marketplace_visible, bookings_enabled)
    VALUES (v_loja.id, v_dona, v_loja.nome, v_loja.slug, 'barbearia',
            'Rua do E2E, 200', 'Brasília', 'DF', '61900000001', 'active', false, true);

    -- o painel (contexto "Dono" e "Recepção") sai de shop_members
    INSERT INTO public.shop_members (shop_id, user_id, role)
    VALUES (v_loja.id, v_dona, 'owner'), (v_loja.id, v_recepcao, 'reception')
    ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;

    INSERT INTO public.professionals (id, shop_id, name, active)
    VALUES (v_loja.prof, v_loja.id, 'Profissional E2E Agenda', true);
    INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
    VALUES (v_loja.serv, v_loja.id, 'Corte E2E Agenda', 50, 30, true, true);
    INSERT INTO public.professional_services (shop_id, professional_id, service_id)
    VALUES (v_loja.id, v_loja.prof, v_loja.serv);
    INSERT INTO public.clients (id, shop_id, name, phone)
    VALUES (v_loja.cliente, v_loja.id, 'Cliente E2E Agenda', '61900000002');

    -- loja H: 08:00–20:00, menos o dia da semana do 3º dia-alvo (fechado); loja S:
    -- os 7 dias fechados
    INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
    SELECT v_loja.id, d,
           CASE WHEN aberto THEN time '08:00' END,
           CASE WHEN aberto THEN time '20:00' END,
           NOT aberto
      FROM generate_series(0, 6) d,
           LATERAL (SELECT v_loja.com_horario
                           AND d <> extract(dow FROM current_setting('brizu.e2e_dia3')::date)
                           AS aberto) a
    ON CONFLICT (shop_id, weekday) DO UPDATE
       SET opens_at = EXCLUDED.opens_at, closes_at = EXCLUDED.closes_at,
           closed = EXCLUDED.closed;
  END LOOP;

  -- compromissos do Google do profissional da loja H: 14:00 (só Google) e 21:00
  -- (Google e fora do expediente juntos), nos dois dias-alvo
  v_prof_h := 'e2a00000-0000-4000-8000-0000000000a1';
  FOREACH v_dia IN ARRAY ARRAY[current_setting('brizu.e2e_dia1')::date,
                               current_setting('brizu.e2e_dia2')::date]
  LOOP
    INSERT INTO public.calendar_busy_blocks (professional_id, start_time, end_time)
    VALUES (v_prof_h, (v_dia + time '14:00') AT TIME ZONE 'America/Sao_Paulo',
                      (v_dia + time '15:00') AT TIME ZONE 'America/Sao_Paulo'),
           (v_prof_h, (v_dia + time '21:00') AT TIME ZONE 'America/Sao_Paulo',
                      (v_dia + time '22:00') AT TIME ZONE 'America/Sao_Paulo');
  END LOOP;

  RAISE NOTICE 'fixture do e2e da agenda pronta (lojas %, %)', v_loja_h, v_loja_s;
END $fixture$;

-- a única saída: a senha, para o executor (que a guarda e não a imprime)
SELECT current_setting('brizu.e2e_senha');
RESET brizu.e2e_senha;
RESET brizu.e2e_token;
RESET brizu.e2e_dia1;
RESET brizu.e2e_dia2;
RESET brizu.e2e_dia3;
