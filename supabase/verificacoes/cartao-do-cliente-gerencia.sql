-- Verificação do cartão salvo do cliente por papel (migração 20261124001660).
-- Roda numa transação e DESFAZ tudo. Só em banco local: npm run test:db-local
-- (roda como supabase_admin para fazer SET SESSION AUTHORIZATION authenticator,
-- como a API; com session_user = postgres o gatilho libera e a prova não valeria).
--
-- Prova:
--   * NINGUÉM pela API (recepção, gerente nem dona) altera stripe_customer_id
--     nem default_payment_method_id (42501), nem cria cliente já com cartão: só
--     o servidor grava (o cadastro de cartão confere os ids na Stripe); a
--     recepção segue editando o resto da ficha;
--   * sessão do servidor (supabase_admin aqui) segue livre;
--   * quem é gerência nas DUAS lojas não move um cliente com cartão de uma
--     loja para a outra (o shop_id do cliente não muda pela API);
--   * o super_admin da plataforma, sem ser da loja, NÃO altera o cartão;
--   * falta em cobrança ('pending') fica congelada para a dona e não se apaga;
--     a 'registered' segue editável.
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE FUNCTION pg_temp.deve_falhar(q text, codigo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE q;
  EXCEPTION WHEN OTHERS THEN
    -- 42501 também vem de RLS: exige a recusa DO GATILHO (mensagem própria)
    IF SQLSTATE = codigo AND SQLERRM LIKE '%cartão salvo do cliente%' THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'FALHOU: esperado SQLSTATE % em: %', codigo, q;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.deve_falhar(text, text) TO authenticated;

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-cartao@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'recepcao-cartao@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000000c3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gerente-cartao@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000000c4', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'superadmin-cartao@teste.invalid', now(), now(), now());

INSERT INTO public.user_roles (user_id, role) VALUES
  ('00000000-0000-4000-8000-0000000000c4', 'super_admin');

INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000000d7', '00000000-0000-4000-8000-0000000000c1', 'Cartao A', 'verif-cartao-a', 'active'),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000000d8', '00000000-0000-4000-8000-0000000000c1', 'Cartao B', 'verif-cartao-b', 'active');

INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-0000000000d7', '00000000-0000-4000-8000-0000000000c2', 'reception'),
  ('00000000-0000-4000-8000-0000000000d7', '00000000-0000-4000-8000-0000000000c3', 'manager'),
  ('00000000-0000-4000-8000-0000000000d8', '00000000-0000-4000-8000-0000000000c3', 'manager');

INSERT INTO public.clients (id, shop_id, name, phone) VALUES
  ('00000000-0000-4000-8000-0000000000e7', '00000000-0000-4000-8000-0000000000d7', 'Cliente do cartao', '+5511900000077');

-- o servidor já gravou o cartão deste cliente (cadastro de cartão)
UPDATE public.clients SET stripe_customer_id = 'cus_servidor', default_payment_method_id = 'pm_servidor0'
 WHERE id = '00000000-0000-4000-8000-0000000000e7';

-- falta de teste (agendamento criado com os gatilhos desligados só aqui)
SET LOCAL session_replication_role = replica;
INSERT INTO public.professionals (id, shop_id, name) VALUES
  ('00000000-0000-4000-8000-0000000000f7', '00000000-0000-4000-8000-0000000000d7', 'Prof cartao');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES
  ('00000000-0000-4000-8000-0000000000f8', '00000000-0000-4000-8000-0000000000d7', 'Corte', 50, 30);
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at) VALUES
  ('00000000-0000-4000-8000-0000000000f9', '00000000-0000-4000-8000-0000000000d7',
   '00000000-0000-4000-8000-0000000000f7', '00000000-0000-4000-8000-0000000000f8',
   '00000000-0000-4000-8000-0000000000e7', now() - interval '2 hours', now() - interval '90 minutes');
SET LOCAL session_replication_role = origin;
INSERT INTO public.barber_no_show_events (id, shop_id, appointment_id, client_id, scheduled_at, charge_amount, charge_status) VALUES
  ('00000000-0000-4000-8000-0000000000fa', '00000000-0000-4000-8000-0000000000d7', '00000000-0000-4000-8000-0000000000f9',
   '00000000-0000-4000-8000-0000000000e7', now() - interval '2 hours', 30, 'pending');

-- a regra única (brizu_gerencia_da_loja): dona e gerente sim; recepção e
-- super_admin da plataforma (sem ser da loja) não
DO $regra$
BEGIN
  IF NOT public.brizu_gerencia_da_loja('00000000-0000-4000-8000-0000000000d7', '00000000-0000-4000-8000-0000000000c1')
     OR NOT public.brizu_gerencia_da_loja('00000000-0000-4000-8000-0000000000d7', '00000000-0000-4000-8000-0000000000c3')
     OR public.brizu_gerencia_da_loja('00000000-0000-4000-8000-0000000000d7', '00000000-0000-4000-8000-0000000000c2')
     OR public.brizu_gerencia_da_loja('00000000-0000-4000-8000-0000000000d7', '00000000-0000-4000-8000-0000000000c4') THEN
    RAISE EXCEPTION 'FALHOU: brizu_gerencia_da_loja não é dona+gerência (sem recepção nem super_admin)';
  END IF;
END $regra$;

-- sessão como a da API
SET SESSION AUTHORIZATION authenticator;

-- 1) recepção: não mexe no cartão; o resto da ficha, sim
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000000c2"}', true);
SELECT pg_temp.deve_falhar(
  $$UPDATE public.clients SET default_payment_method_id = 'pm_recepcao'
     WHERE id = '00000000-0000-4000-8000-0000000000e7'$$, '42501');
SELECT pg_temp.deve_falhar(
  $$UPDATE public.clients SET stripe_customer_id = 'cus_recepcao'
     WHERE id = '00000000-0000-4000-8000-0000000000e7'$$, '42501');
SELECT pg_temp.deve_falhar(
  $$INSERT INTO public.clients (shop_id, name, phone, default_payment_method_id)
    VALUES ('00000000-0000-4000-8000-0000000000d7', 'Novo com cartao', '+5511900000078', 'pm_x')$$, '42501');
DO $recepcao$
DECLARE n int;
BEGIN
  UPDATE public.clients SET name = 'Nome trocado pela recepcao'
   WHERE id = '00000000-0000-4000-8000-0000000000e7';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'FALHOU: recepção não editou o nome do cliente (% linhas)', n; END IF;
END $recepcao$;

-- 2) gerente: também não grava o cartão direto pela API
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000000c3"}', true);
SELECT pg_temp.deve_falhar(
  $$UPDATE public.clients SET default_payment_method_id = 'pm_gerente'
     WHERE id = '00000000-0000-4000-8000-0000000000e7'$$, '42501');

-- 3) dona: também não grava o cartão direto pela API
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000000c1"}', true);
SELECT pg_temp.deve_falhar(
  $$UPDATE public.clients SET stripe_customer_id = 'cus_dona'
     WHERE id = '00000000-0000-4000-8000-0000000000e7'$$, '42501');

-- 3b) super_admin da plataforma, sem ser da loja: não altera o cartão
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000000c4"}', true);
DO $superadmin$
DECLARE n int;
BEGIN
  BEGIN
    UPDATE public.clients SET default_payment_method_id = 'pm_superadmin'
     WHERE id = '00000000-0000-4000-8000-0000000000e7';
    GET DIAGNOSTICS n = ROW_COUNT;
  EXCEPTION WHEN insufficient_privilege THEN
    n := 0; -- recusa (RLS ou gatilho): o que importa é não ter mudado
  END;
END $superadmin$;

-- 3c) dona: falta em cobrança ('pending') está congelada
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000000c1"}', true);
-- a API não escreve faltas por nenhum caminho (20261124001880): só as funções
-- do banco gravam e desfazem
DO $sem_escrita$
BEGIN
  IF has_table_privilege('authenticated', 'public.barber_no_show_events', 'INSERT')
     OR has_table_privilege('authenticated', 'public.barber_no_show_events', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.barber_no_show_events', 'DELETE')
     OR has_table_privilege('anon', 'public.barber_no_show_events', 'INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'FALHOU: a API tem escrita em barber_no_show_events';
  END IF;
END $sem_escrita$;
DO $congelada$
BEGIN
  BEGIN
    UPDATE public.barber_no_show_events SET charge_amount = 999
     WHERE id = '00000000-0000-4000-8000-0000000000fa';
  EXCEPTION WHEN insufficient_privilege THEN
    -- desde a 20261124001880 a API não tem escrita nesta tabela (REVOKE): a
    -- recusa vem do privilégio; o gatilho de congelamento fica como 2ª barreira
    IF SQLERRM LIKE '%falta em cobrança%'
       OR SQLERRM LIKE '%permission denied for table barber_no_show_events%' THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'FALHOU: a dona alterou o valor de uma falta em cobrança';
END $congelada$;

-- 3d) dona: falta em cobrança também não se apaga
DO $nao_apaga$
BEGIN
  BEGIN
    DELETE FROM public.barber_no_show_events WHERE id = '00000000-0000-4000-8000-0000000000fa';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM LIKE '%não pode ser apagada%'
       OR SQLERRM LIKE '%permission denied for table barber_no_show_events%' THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'FALHOU: a dona apagou uma falta em cobrança';
END $nao_apaga$;

-- 4) gerência nas DUAS lojas tenta mover o cliente (já com cartão) para a loja B
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000000c3"}', true);
-- aceita os dois jeitos de impedir (shop_id mantido em silêncio pelo gatilho
-- antigo, ou a recusa do gatilho do cartão); o que importa é a loja final
DO $mover_tentativa$
BEGIN
  UPDATE public.clients SET shop_id = '00000000-0000-4000-8000-0000000000d8'
   WHERE id = '00000000-0000-4000-8000-0000000000e7';
EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM NOT LIKE '%não muda de loja%' THEN RAISE; END IF;
END $mover_tentativa$;

RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $superadmin_conferir$
DECLARE pm text;
BEGIN
  SELECT default_payment_method_id INTO pm FROM public.clients
   WHERE id = '00000000-0000-4000-8000-0000000000e7';
  IF pm = 'pm_superadmin' THEN
    RAISE EXCEPTION 'FALHOU: super_admin de fora da loja alterou o cartão';
  END IF;
END $superadmin_conferir$;

DO $registered$
BEGIN
  -- depois de sair de 'pending' (pelo servidor), a falta volta a ser editável
  UPDATE public.barber_no_show_events SET charge_status = 'registered'
   WHERE id = '00000000-0000-4000-8000-0000000000fa';
END $registered$;

-- falta PAGA (gravada pelo servidor) não reabre pela API
UPDATE public.barber_no_show_events SET charge_status = 'paid'
 WHERE id = '00000000-0000-4000-8000-0000000000fa';
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000000c1"}', true);
DO $paga$
BEGIN
  BEGIN
    UPDATE public.barber_no_show_events SET charge_status = 'registered'
     WHERE id = '00000000-0000-4000-8000-0000000000fa';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM LIKE '%falta em cobrança%'
       OR SQLERRM LIKE '%permission denied for table barber_no_show_events%' THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'FALHOU: a dona reabriu uma falta já paga';
END $paga$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- o checkout confere a dona pelo cliente do servidor: a função de posse
-- responde como service_role
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $posse_servidor$
BEGIN
  IF NOT public.is_shop_primary_owner('00000000-0000-4000-8000-0000000000d7', '00000000-0000-4000-8000-0000000000c1')
     OR public.is_shop_primary_owner('00000000-0000-4000-8000-0000000000d7', '00000000-0000-4000-8000-0000000000c3') THEN
    RAISE EXCEPTION 'FALHOU: is_shop_primary_owner como service_role não confere a dona';
  END IF;
END $posse_servidor$;
RESET ROLE;

DO $mover$
DECLARE loja uuid;
BEGIN
  SELECT shop_id INTO loja FROM public.clients WHERE id = '00000000-0000-4000-8000-0000000000e7';
  IF loja <> '00000000-0000-4000-8000-0000000000d7' THEN
    RAISE EXCEPTION 'FALHOU: cliente com cartão mudou de loja pela API (agora %)', loja;
  END IF;
END $mover$;

-- 5) sessão do servidor segue livre e o valor final é o da dona/gerente
DO $servidor$
DECLARE c record;
BEGIN
  UPDATE public.clients SET default_payment_method_id = 'pm_servidor'
   WHERE id = '00000000-0000-4000-8000-0000000000e7';
  SELECT name, stripe_customer_id, default_payment_method_id INTO c
    FROM public.clients WHERE id = '00000000-0000-4000-8000-0000000000e7';
  IF c.name <> 'Nome trocado pela recepcao' OR c.stripe_customer_id <> 'cus_servidor'
     OR c.default_payment_method_id <> 'pm_servidor' THEN
    RAISE EXCEPTION 'FALHOU: estado final inesperado: %', row_to_json(c);
  END IF;
END $servidor$;

ROLLBACK;
