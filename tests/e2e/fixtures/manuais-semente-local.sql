-- Dados que os specs da suíte manual esperam (agenda, realtime e
-- cancelamento-remarcacao), em cima da semente do CI, para eles rodarem
-- inteiros no PC na prova do trace (E2E_PROVA_TRACE=1 de
-- scripts/e2e/agendamento-banco-local.sh).
--
-- SÓ ACRESCENTA, e só no modo de prova: a semente (scripts/ci/semear-banco-descartavel.sql)
-- e a fixture do TEC-12 (agendamento-cliente-e-dona.sql) ficam como estão, e
-- o caminho normal do executor (o do CI) não aplica este arquivo. Roda DEPOIS
-- daquela fixture, que apaga as fichas e os agendamentos da loja A a cada
-- execução; o que nasce aqui sai com a semente (scripts/e2e/remover-semente-local.sql
-- apaga as lojas e os 4 usuários ci-semente-*).
--
-- Na loja A, no profissional e no serviço da semente:
--   - a ficha avulsa "Cliente Agenda E2E", com um agendamento HOJE às 12:00: a
--     agenda abre no dia de hoje (visão Dia, sem botão de avançar), e agenda.spec
--     procura esse nome (E2E_CLIENT_NAME, que o executor exporta);
--   - ci-semente-comum-2 ganha login e a ficha "Cliente E2E", com um agendamento
--     AMANHÃ às 10:00 (o que cancelamento-remarcacao.spec remarca e depois
--     cancela; o cliente só vê agendamentos futuros);
--   - ci-semente-comum-1 ganha a ficha "Cliente Tempo Real", com um agendamento
--     amanhã às 14:00 (o próprio do realtime.spec, que o cancela: os dois specs
--     não disputam a mesma linha).
-- O vínculo é por auth_user_id, com user_id NULL, como link_clients_to_auth_user
-- cria em produção (é o caminho que pegou o defeito do cancelamento/remarcação).
--
-- A senha do comum 2 é a MESMA das outras contas da semente sem passar como
-- texto: o hash bcrypt é copiado da dona A (que a fixture do TEC-12 já preparou).
-- O executor envia tests/e2e/fixtures/login-por-senha.sql antes, na mesma conexão.
-- Só roda em banco marcado como local, nunca em produção.

\set ON_ERROR_STOP 1

-- uma transação só: login do comum 2, fichas e agendamentos entram juntos ou
-- nada entra (com ON_ERROR_STOP o psql sai sem o COMMIT e o banco desfaz)
BEGIN;

DO $manuais$
DECLARE
  v_dona uuid := 'c1000000-0000-4000-8000-0000000000a1';
  v_comum1 uuid := 'c1000000-0000-4000-8000-0000000000c1';
  v_comum2 uuid := 'c1000000-0000-4000-8000-0000000000c2';
  v_loja uuid;
  v_prof uuid;
  v_serv uuid;
  v_cli_e2e uuid := gen_random_uuid();
  v_cli_rt uuid := gen_random_uuid();
  v_cli_agenda uuid := gen_random_uuid();
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_amanha date := (now() AT TIME ZONE 'America/Sao_Paulo')::date + 1;
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database()
                       AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;

  SELECT id INTO v_loja FROM public.shops
   WHERE slug = 'ci-semente-loja-a' AND owner_id = v_dona;
  SELECT id INTO v_prof FROM public.professionals
   WHERE shop_id = v_loja AND user_id = v_dona AND active;
  SELECT id INTO v_serv FROM public.services
   WHERE shop_id = v_loja AND name = 'Corte da semente' AND active;
  IF v_loja IS NULL OR v_prof IS NULL OR v_serv IS NULL THEN
    RAISE EXCEPTION 'semente ausente ou incompleta: aplique a semente e a fixture do TEC-12 antes';
  END IF;
  -- a dona A já tem a senha da execução (a fixture do TEC-12 roda antes)
  IF NOT EXISTS (SELECT 1 FROM auth.users
                  WHERE id = v_dona AND coalesce(encrypted_password, '') LIKE '$2%') THEN
    RAISE EXCEPTION 'a dona A ainda não tem senha: aplique a fixture do TEC-12 antes';
  END IF;
  -- os dois comuns entram sem ficha em loja nenhuma (a fixture do TEC-12 apagou
  -- as da loja A; ficha em outra loja seria estado que este arquivo não conhece)
  IF EXISTS (SELECT 1 FROM public.clients
              WHERE auth_user_id IN (v_comum1, v_comum2) OR user_id IN (v_comum1, v_comum2)) THEN
    RAISE EXCEPTION 'um comum da semente já tem ficha de cliente; recrie a semente';
  END IF;

  -- login do comum 2: o trecho comum deixa o usuário pronto para o GoTrue, com
  -- uma senha sorteada aqui e descartada; depois o hash vira o da dona A
  PERFORM pg_temp.e2e_login_por_senha(v_comum2, 'ci-semente-comum-2@teste.invalid',
                                      encode(extensions.gen_random_bytes(24), 'hex'), false);
  UPDATE auth.users
     SET encrypted_password = (SELECT encrypted_password FROM auth.users WHERE id = v_dona)
   WHERE id = v_comum2;

  INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id, user_id)
  VALUES (v_cli_e2e, v_loja, 'Cliente E2E', '61900000101', v_comum2, NULL),
         (v_cli_rt, v_loja, 'Cliente Tempo Real', '61900000102', v_comum1, NULL),
         (v_cli_agenda, v_loja, 'Cliente Agenda E2E', '61900000103', NULL, NULL);
  -- ids novos a cada execução (o outbox guarda o id do agendamento apagado)
  INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id,
                                   starts_at, ends_at, status, price)
  VALUES (gen_random_uuid(), v_loja, v_cli_e2e, v_prof, v_serv,
          (v_amanha + time '10:00') AT TIME ZONE 'America/Sao_Paulo',
          (v_amanha + time '10:30') AT TIME ZONE 'America/Sao_Paulo', 'confirmed', 50),
         (gen_random_uuid(), v_loja, v_cli_rt, v_prof, v_serv,
          (v_amanha + time '14:00') AT TIME ZONE 'America/Sao_Paulo',
          (v_amanha + time '14:30') AT TIME ZONE 'America/Sao_Paulo', 'confirmed', 50),
         (gen_random_uuid(), v_loja, v_cli_agenda, v_prof, v_serv,
          (v_hoje + time '12:00') AT TIME ZONE 'America/Sao_Paulo',
          (v_hoje + time '12:30') AT TIME ZONE 'America/Sao_Paulo', 'confirmed', 50);

  RAISE NOTICE 'dados da suíte manual prontos: hoje 12:00 (Cliente Agenda E2E); % 10:00 (Cliente E2E) e 14:00 (Cliente Tempo Real)', v_amanha;
END $manuais$;

COMMIT;
