-- Fixture do e2e do agendamento público (TEC-12): cliente SEM vínculo com a
-- loja reserva um horário livre; a DONA, em outra sessão, o reencontra na Agenda.
--
-- Parte da semente do banco descartável (scripts/ci/semear-banco-descartavel.sql):
-- loja ci-semente-loja-a (dona ci-semente-dona-a, que também atende), e o
-- usuário comum ci-semente-comum-1, que não é dono, membro nem cliente da loja.
-- A semente só cria as linhas de auth.users com id e e-mail; aqui elas ganham o
-- que o GoTrue exige para entrar com senha (ver fixtures/cliente-comum.sql).
--
-- Recria o estado a cada execução: apaga os agendamentos e as fichas de cliente
-- da loja A e semeia, no MESMO profissional, serviço e data (hoje + 2 dias no
-- fuso da loja), um horário OCUPADO às 10:00; o das 10:30 fica livre.
--
-- A senha é sorteada AQUI, no banco (gen_random_bytes): nenhum comando enviado
-- ao servidor a contém como texto (log_statement=all não a registra). A ÚNICA
-- saída desta fixture é a senha, lida pelo executor
-- (scripts/e2e/agendamento-banco-local.sh), que a guarda numa variável e nunca a
-- imprime. O token da execução (não é segredo) vem do executor pela entrada
-- padrão e entra no nome da loja A: o spec só segue se a página pública do APP
-- mostrar esse nome, prova de que o app lê ESTE banco (e não outro).
-- Só roda em banco marcado como local, nunca em produção.

\set ON_ERROR_STOP 1
\if :{?e2e_dia}
\else
  \echo 'e2e_dia é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif
\if :{?e2e_token}
\else
  \echo 'e2e_token é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif

-- sem saída: a senha nasce no banco e só sai no fim, para o executor
\o /dev/null
SELECT set_config('brizu.e2e_senha', encode(extensions.gen_random_bytes(24), 'hex'), false);
SELECT set_config('brizu.e2e_token', :'e2e_token', false);
SELECT set_config('brizu.e2e_dia', :'e2e_dia', false);
\o

DO $fixture$
DECLARE
  v_dona uuid := 'c1000000-0000-4000-8000-0000000000a1';
  v_comum uuid := 'c1000000-0000-4000-8000-0000000000c1';
  -- ids novos a cada execução: o outbox guarda o id do agendamento apagado
  -- (índice único por agendamento e canal) e um id fixo colidiria
  v_ocupado uuid := gen_random_uuid();
  v_cli_ocupado uuid := gen_random_uuid();
  v_senha text := current_setting('brizu.e2e_senha');
  v_token text := current_setting('brizu.e2e_token');
  v_loja uuid;
  v_prof uuid;
  v_serv uuid;
  v_dia date;
  v_inicio timestamptz;
  v_u record;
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

  SELECT id INTO v_loja FROM public.shops
   WHERE slug = 'ci-semente-loja-a' AND owner_id = v_dona;
  IF v_loja IS NULL THEN
    RAISE EXCEPTION 'semente ausente: aplique scripts/ci/semear-banco-descartavel.sql antes';
  END IF;
  SELECT id INTO v_prof FROM public.professionals
   WHERE shop_id = v_loja AND user_id = v_dona AND active;
  SELECT id INTO v_serv FROM public.services
   WHERE shop_id = v_loja AND name = 'Corte da semente' AND active;
  IF v_prof IS NULL OR v_serv IS NULL THEN
    RAISE EXCEPTION 'semente incompleta: profissional ou serviço da loja A ausente';
  END IF;

  -- login por senha para a dona A e o comum 1 (colunas de token como string
  -- vazia e a identidade "email": sem isso o GoTrue devolve 500)
  FOR v_u IN SELECT * FROM (VALUES (v_dona, 'ci-semente-dona-a@teste.invalid'),
                                   (v_comum, 'ci-semente-comum-1@teste.invalid')) AS t(id, email)
  LOOP
    UPDATE auth.users
       SET instance_id = '00000000-0000-0000-0000-000000000000',
           aud = 'authenticated', role = 'authenticated',
           encrypted_password = extensions.crypt(v_senha, extensions.gen_salt('bf')),
           email_confirmed_at = coalesce(email_confirmed_at, now()),
           created_at = coalesce(created_at, now()), updated_at = now(),
           confirmation_token = '', recovery_token = '', email_change_token_new = '',
           email_change = '', email_change_token_current = '', phone_change = '',
           phone_change_token = '', reauthentication_token = '',
           raw_app_meta_data = '{"provider":"email","providers":["email"]}'::jsonb,
           raw_user_meta_data = '{"email_verified":true}'::jsonb
     WHERE id = v_u.id AND email = v_u.email;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'semente sem o usuário %', v_u.email;
    END IF;
    INSERT INTO auth.identities (id, provider_id, user_id, identity_data, provider,
                                 last_sign_in_at, created_at, updated_at)
    VALUES (gen_random_uuid(), v_u.id::text, v_u.id,
            jsonb_build_object('sub', v_u.id::text, 'email', v_u.email,
                               'email_verified', true, 'phone_verified', false),
            'email', now(), now(), now())
    ON CONFLICT (provider_id, provider) DO NOTHING;
  END LOOP;

  -- nome com o token desta execução (o spec confere na página pública do app)
  UPDATE public.shops SET name = 'CI Semente Barbearia A ' || v_token WHERE id = v_loja;

  -- a semente grava só shops.owner_id; o painel (contexto "Dono") sai de
  -- shop_members, que o cadastro real cria para a dona
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, v_dona, 'owner')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = 'owner';

  -- estado novo a cada execução: nada da execução anterior na loja A
  -- consumo de agendamento barra a exclusão (RESTRICT): sai primeiro
  DELETE FROM public.appointment_consumption_runs r
   USING public.appointments a
   WHERE r.appointment_id = a.id AND a.shop_id = v_loja;
  DELETE FROM public.appointments WHERE shop_id = v_loja;
  DELETE FROM public.clients WHERE shop_id = v_loja;

  -- o comum 1 entra como cliente SEM vínculo: nem dono, nem membro, nem ficha
  IF EXISTS (SELECT 1 FROM public.shop_members WHERE user_id = v_comum)
     OR EXISTS (SELECT 1 FROM public.shops WHERE owner_id = v_comum)
     OR EXISTS (SELECT 1 FROM public.clients WHERE auth_user_id = v_comum OR user_id = v_comum) THEN
    RAISE EXCEPTION 'o usuário comum tem vínculo com alguma loja; recrie o banco';
  END IF;

  -- hoje + 2 dias no fuso da loja; a semente abre os 7 dias, 08:00–20:00
  -- a data-alvo vem do executor, calculada UMA vez (fixture, spec e conferência
  -- usam a mesma, mesmo que a execução cruze a meia-noite); tem de ser futura e
  -- caber nos 14 dias que a página pública oferece
  v_dia := current_setting('brizu.e2e_dia')::date;
  IF v_dia <= (now() AT TIME ZONE 'America/Sao_Paulo')::date
     OR v_dia > (now() AT TIME ZONE 'America/Sao_Paulo')::date + 12 THEN
    RAISE EXCEPTION 'recusado: data-alvo % fora da janela (amanhã a hoje + 12)', v_dia;
  END IF;
  v_inicio := (v_dia + time '10:00') AT TIME ZONE 'America/Sao_Paulo';

  INSERT INTO public.clients (id, shop_id, name, phone)
  VALUES (v_cli_ocupado, v_loja, 'Cliente do horário ocupado', '61900000099');
  INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id,
                                   starts_at, ends_at, status, price)
  VALUES (v_ocupado, v_loja, v_cli_ocupado, v_prof, v_serv,
          v_inicio, v_inicio + interval '30 minutes', 'confirmed', 50);

  RAISE NOTICE 'fixture do e2e pronta: % ocupado 10:00–10:30 (livre 10:30) em %', v_dia, v_loja;
END $fixture$;

-- a única saída: a senha, para o executor (que a guarda e não a imprime)
SELECT current_setting('brizu.e2e_senha');
RESET brizu.e2e_senha;
RESET brizu.e2e_token;
RESET brizu.e2e_dia;
