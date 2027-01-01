-- Prova da migração 20261124001870 (views client_booked_shops,
-- client_booked_services e client_booked_professionals, definer).
-- Lidas como cada papel, as três têm de devolver SÓ linhas ligadas a
-- agendamentos do usuário logado como cliente, mesmo com a loja fora da vitrine:
--   * cliente A (vínculo auth_user_id) vê a loja, o serviço e o profissional
--     dos agendamentos dele (inclusive só com agendamento cancelado) e NÃO vê
--     os do cliente B;
--   * cliente B (legado user_id) vê os dele e não os do A;
--   * ficha de cliente SEM agendamento não dá acesso a nada;
--   * cliente D com fichas em DUAS lojas (uma por auth_user_id, outra por
--     user_id) vê as duas;
--   * agendamento SEM cliente (client_id nulo) não abre nada para ninguém;
--   * agendamento INCOERENTE (serviço e profissional de outra loja, ou a
--     ficha do cliente de outra loja) não leva ao cliente nome de recurso nem
--     de loja alheia;
--   * a dona da loja e um profissional da equipe (não clientes) não veem nada;
--   * um filtro do chamador não amplia nada (security_barrier);
--   * anon não lê nenhuma das três (sem privilégio); authenticated só SELECT;
--     colunas: loja id, name e timezone (20261124003261); serviço e profissional id, shop_id e name; as
--     três rodam com os direitos da dona (security_invoker=false).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

-- Cenário (como postgres, gatilhos de cadastro desligados só nesta transação):
-- loja X (fora da vitrine) com agendamentos do cliente A (um confirmado e um
-- cancelado); loja Y (fora da vitrine) com agendamento do cliente B; na loja
-- Y, o cliente C tem ficha mas nenhum agendamento; o usuário D tem ficha nas
-- duas lojas (X por auth_user_id, Y pelo legado user_id), com um agendamento
-- em cada; na loja X, um agendamento SEM cliente; o usuário E é profissional
-- (membro) da loja X. Dois agendamentos INCOERENTES do cliente A (gravados
-- por fora, como legado): na loja X com serviço e profissional da loja Y; e na
-- loja Y com a ficha de A (que é da loja X).
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-8000-00000000f101', 'dona-x-1870@teste.invalid'),
  ('00000000-0000-4000-8000-00000000f102', 'dona-y-1870@teste.invalid'),
  ('00000000-0000-4000-8000-00000000f103', 'cli-a-1870@teste.invalid'),
  ('00000000-0000-4000-8000-00000000f104', 'cli-b-1870@teste.invalid'),
  ('00000000-0000-4000-8000-00000000f105', 'cli-c-1870@teste.invalid'),
  ('00000000-0000-4000-8000-00000000f106', 'cli-d-1870@teste.invalid'),
  ('00000000-0000-4000-8000-00000000f107', 'prof-e-1870@teste.invalid');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, marketplace_visible, plan_status, bookings_enabled, city) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-00000000f110', '00000000-0000-4000-8000-00000000f101', 'Loja X 1870', 'loja-x-1870', 'America/Sao_Paulo', false, 'active', true, 'Prova'),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-00000000f111', '00000000-0000-4000-8000-00000000f102', 'Loja Y 1870', 'loja-y-1870', 'America/Sao_Paulo', false, 'active', true, 'Prova');
INSERT INTO public.professionals (id, shop_id, name, active) VALUES
  ('00000000-0000-4000-8000-00000000f120', '00000000-0000-4000-8000-00000000f110', 'Pro X 1870', true),
  ('00000000-0000-4000-8000-00000000f121', '00000000-0000-4000-8000-00000000f111', 'Pro Y 1870', true);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active) VALUES
  ('00000000-0000-4000-8000-00000000f130', '00000000-0000-4000-8000-00000000f110', 'Corte X 1870', 50, 30, true),
  ('00000000-0000-4000-8000-00000000f131', '00000000-0000-4000-8000-00000000f111', 'Corte Y 1870', 50, 30, true);
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id, user_id) VALUES
  ('00000000-0000-4000-8000-00000000f140', '00000000-0000-4000-8000-00000000f110', 'Cliente A', '11900001870', '00000000-0000-4000-8000-00000000f103', NULL),
  ('00000000-0000-4000-8000-00000000f141', '00000000-0000-4000-8000-00000000f111', 'Cliente B', '11900001871', NULL, '00000000-0000-4000-8000-00000000f104'),
  ('00000000-0000-4000-8000-00000000f142', '00000000-0000-4000-8000-00000000f111', 'Cliente C', '11900001872', '00000000-0000-4000-8000-00000000f105', NULL),
  ('00000000-0000-4000-8000-00000000f143', '00000000-0000-4000-8000-00000000f110', 'Cliente D em X', '11900001873', '00000000-0000-4000-8000-00000000f106', NULL),
  ('00000000-0000-4000-8000-00000000f144', '00000000-0000-4000-8000-00000000f111', 'Cliente D em Y', '11900001874', NULL, '00000000-0000-4000-8000-00000000f106');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-00000000f110', '00000000-0000-4000-8000-00000000f107', 'professional');
INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, price) VALUES
  ('00000000-0000-4000-8000-00000000f110', '00000000-0000-4000-8000-00000000f140', '00000000-0000-4000-8000-00000000f120', '00000000-0000-4000-8000-00000000f130', now() + interval '1 day', now() + interval '1 day 30 minutes', 'confirmed', 50),
  ('00000000-0000-4000-8000-00000000f110', '00000000-0000-4000-8000-00000000f140', '00000000-0000-4000-8000-00000000f120', '00000000-0000-4000-8000-00000000f130', now() - interval '5 days', now() - interval '5 days' + interval '30 minutes', 'canceled', 50),
  ('00000000-0000-4000-8000-00000000f111', '00000000-0000-4000-8000-00000000f141', '00000000-0000-4000-8000-00000000f121', '00000000-0000-4000-8000-00000000f131', now() + interval '2 days', now() + interval '2 days 30 minutes', 'confirmed', 50),
  ('00000000-0000-4000-8000-00000000f110', '00000000-0000-4000-8000-00000000f143', '00000000-0000-4000-8000-00000000f120', '00000000-0000-4000-8000-00000000f130', now() + interval '3 days', now() + interval '3 days 30 minutes', 'confirmed', 50),
  ('00000000-0000-4000-8000-00000000f111', '00000000-0000-4000-8000-00000000f144', '00000000-0000-4000-8000-00000000f121', '00000000-0000-4000-8000-00000000f131', now() + interval '4 days', now() + interval '4 days 30 minutes', 'confirmed', 50),
  ('00000000-0000-4000-8000-00000000f110', NULL, '00000000-0000-4000-8000-00000000f120', '00000000-0000-4000-8000-00000000f130', now() + interval '6 days', now() + interval '6 days 30 minutes', 'confirmed', 50),
  ('00000000-0000-4000-8000-00000000f110', '00000000-0000-4000-8000-00000000f140', '00000000-0000-4000-8000-00000000f121', '00000000-0000-4000-8000-00000000f131', now() + interval '7 days', now() + interval '7 days 30 minutes', 'pending', 50),
  ('00000000-0000-4000-8000-00000000f111', '00000000-0000-4000-8000-00000000f140', '00000000-0000-4000-8000-00000000f121', '00000000-0000-4000-8000-00000000f131', now() + interval '8 days', now() + interval '8 days 30 minutes', 'pending', 50);
SET LOCAL session_replication_role = origin;

-- O que o usuário logado vê nas três views, numa linha só (ordem estável):
-- 'lojas|serviços|profissionais', cada parte 'nome' separado por ';'.
CREATE FUNCTION pg_temp.visto() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce((SELECT string_agg(name, ';' ORDER BY name) FROM public.client_booked_shops), '')
    || '|' || coalesce((SELECT string_agg(name || '@' || shop_id, ';' ORDER BY name) FROM public.client_booked_services), '')
    || '|' || coalesce((SELECT string_agg(name || '@' || shop_id, ';' ORDER BY name) FROM public.client_booked_professionals), '')
$$;
GRANT EXECUTE ON FUNCTION pg_temp.visto() TO authenticated;

-- 1) ACL e forma das views (como postgres)
DO $$
DECLARE v text; v_cols text; v_esperado text; v_opts text[];
BEGIN
  FOREACH v IN ARRAY ARRAY['public.client_booked_shops', 'public.client_booked_services', 'public.client_booked_professionals'] LOOP
    IF has_table_privilege('anon', v, 'SELECT') THEN
      RAISE EXCEPTION 'anon não pode ler %', v;
    END IF;
    IF NOT has_table_privilege('authenticated', v, 'SELECT') THEN
      RAISE EXCEPTION 'authenticated tem de ler %', v;
    END IF;
    IF has_table_privilege('service_role', v, 'INSERT') OR has_table_privilege('service_role', v, 'UPDATE')
       OR has_table_privilege('service_role', v, 'DELETE') OR NOT has_table_privilege('service_role', v, 'SELECT') THEN
      RAISE EXCEPTION 'service_role só pode ter SELECT em %', v;
    END IF;
    IF has_table_privilege('authenticated', v, 'INSERT') OR has_table_privilege('authenticated', v, 'UPDATE')
       OR has_table_privilege('authenticated', v, 'DELETE') OR has_table_privilege('authenticated', v, 'TRUNCATE')
       OR has_table_privilege('authenticated', v, 'REFERENCES') OR has_table_privilege('authenticated', v, 'TRIGGER') THEN
      RAISE EXCEPTION 'authenticated só pode ter SELECT em %', v;
    END IF;
    SELECT string_agg(attname, ',' ORDER BY attnum) INTO v_cols
      FROM pg_attribute WHERE attrelid = v::regclass AND attnum > 0 AND NOT attisdropped;
    v_esperado := CASE WHEN v = 'public.client_booked_shops' THEN 'id,name,timezone' ELSE 'id,shop_id,name' END;
    IF v_cols IS DISTINCT FROM v_esperado THEN
      RAISE EXCEPTION '% com colunas inesperadas: %', v, v_cols;
    END IF;
    SELECT reloptions INTO v_opts FROM pg_class WHERE oid = v::regclass;
    IF NOT (v_opts @> ARRAY['security_barrier=true'] AND v_opts @> ARRAY['security_invoker=false']) THEN
      RAISE EXCEPTION 'opções de % inesperadas: %', v, v_opts;
    END IF;
  END LOOP;
END $$;

-- 2) cliente A (vínculo auth_user_id): só o que é dos agendamentos dele
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f103","role":"authenticated"}', true);
DO $$
DECLARE v text := pg_temp.visto();
BEGIN
  IF v IS DISTINCT FROM 'Loja X 1870|Corte X 1870@00000000-0000-4000-8000-00000000f110|Pro X 1870@00000000-0000-4000-8000-00000000f110' THEN
    RAISE EXCEPTION 'cliente A devia ver só loja, serviço e profissional da loja X; viu %', v;
  END IF;
  -- filtro do chamador não amplia (security_barrier)
  IF (SELECT count(*) FROM public.client_booked_shops WHERE id = '00000000-0000-4000-8000-00000000f111') <> 0
     OR (SELECT count(*) FROM public.client_booked_shops WHERE name = 'Loja Y 1870') <> 0
     OR (SELECT count(*) FROM public.client_booked_services WHERE id = '00000000-0000-4000-8000-00000000f131') <> 0
     OR (SELECT count(*) FROM public.client_booked_services WHERE shop_id = '00000000-0000-4000-8000-00000000f111') <> 0
     OR (SELECT count(*) FROM public.client_booked_professionals WHERE id = '00000000-0000-4000-8000-00000000f121') <> 0
     OR (SELECT count(*) FROM public.client_booked_professionals WHERE name = 'Pro Y 1870') <> 0 THEN
    RAISE EXCEPTION 'cliente A enxergou dado do cliente B por filtro';
  END IF;
  IF (SELECT timezone FROM public.client_booked_shops) IS DISTINCT FROM 'America/Sao_Paulo' THEN
    RAISE EXCEPTION 'o cliente tem de ler o fuso da própria loja';
  END IF;
  -- a loja fora da vitrine não está na marketplace_shops (é o caso que a view resolve)
  IF (SELECT count(*) FROM public.marketplace_shops WHERE id = '00000000-0000-4000-8000-00000000f110') <> 0 THEN
    RAISE EXCEPTION 'cenário inválido: a loja X apareceu na vitrine';
  END IF;
  -- e as tabelas de base continuam fechadas para o cliente (a view não abre a RLS)
  IF (SELECT count(*) FROM public.services WHERE id = '00000000-0000-4000-8000-00000000f130') <> 0
     OR (SELECT count(*) FROM public.professionals WHERE id = '00000000-0000-4000-8000-00000000f120') <> 0
     OR (SELECT count(*) FROM public.shops WHERE id = '00000000-0000-4000-8000-00000000f110') <> 0 THEN
    RAISE EXCEPTION 'cenário inválido: o cliente A lê services, professionals ou shops direto';
  END IF;
END $$;
RESET ROLE;

-- 2b) contato dos estabelecimentos (20261124003376): só com horário marcado e não encerrado
SAVEPOINT contato;
UPDATE public.shops SET address = 'Rua X 1870', phone = '1130001870', whatsapp = '11970001870'
 WHERE id = '00000000-0000-4000-8000-00000000f110';

CREATE FUNCTION pg_temp.contatos(_sub text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _sub, 'role', 'authenticated')::text, true);
  SELECT coalesce(string_agg(concat_ws(',', right(shop_id::text, 4), address, phone, whatsapp), ';' ORDER BY shop_id), '')
    INTO v FROM public.brizu_contato_das_minhas_lojas();
  RETURN v;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.contatos(text) TO authenticated;

SET LOCAL ROLE authenticated;
DO $$
DECLARE v text;
BEGIN
  -- cliente A, loja X fora da vitrine: endereço, telefone e WhatsApp; nada da loja Y
  v := pg_temp.contatos('00000000-0000-4000-8000-00000000f103');
  IF v IS DISTINCT FROM 'f110,Rua X 1870,1130001870,11970001870' THEN
    RAISE EXCEPTION 'cliente A devia receber só o contato da loja X; viu %', v;
  END IF;
  -- usuário D, horário nas duas
  v := pg_temp.contatos('00000000-0000-4000-8000-00000000f106');
  IF v NOT LIKE 'f110,%;f111%' THEN
    RAISE EXCEPTION 'usuário D devia receber o contato das duas lojas; viu %', v;
  END IF;
  -- sem horário (ficha só), profissional da equipe e dona: nada
  IF pg_temp.contatos('00000000-0000-4000-8000-00000000f105') <> ''
     OR pg_temp.contatos('00000000-0000-4000-8000-00000000f107') <> ''
     OR pg_temp.contatos('00000000-0000-4000-8000-00000000f101') <> '' THEN
    RAISE EXCEPTION 'quem não tem horário marcado não pode receber contato';
  END IF;
  -- sessão sem usuário
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  BEGIN
    PERFORM * FROM public.brizu_contato_das_minhas_lojas();
    RAISE EXCEPTION 'sem sessão não pode ler contato';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

-- só horário cancelado, com falta ou já encerrado: o contato some
SET LOCAL session_replication_role = replica;
UPDATE public.appointments SET status = 'canceled'
 WHERE client_id = '00000000-0000-4000-8000-00000000f140';
UPDATE public.appointments SET status = 'no_show'
 WHERE client_id = '00000000-0000-4000-8000-00000000f141';
UPDATE public.appointments SET starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour'
 WHERE client_id IN ('00000000-0000-4000-8000-00000000f143', '00000000-0000-4000-8000-00000000f144');
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  IF pg_temp.contatos('00000000-0000-4000-8000-00000000f103') <> ''
     OR pg_temp.contatos('00000000-0000-4000-8000-00000000f104') <> ''
     OR pg_temp.contatos('00000000-0000-4000-8000-00000000f106') <> '' THEN
    RAISE EXCEPTION 'horário cancelado, com falta ou encerrado não pode dar contato';
  END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_contato_das_minhas_lojas()', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon não pode executar o contato das lojas';
  END IF;
END $$;
ROLLBACK TO SAVEPOINT contato;

-- 3) cliente A só com o agendamento CANCELADO: continua vendo (histórico)
SET LOCAL session_replication_role = replica;
DELETE FROM public.appointments
 WHERE client_id = '00000000-0000-4000-8000-00000000f140' AND status = 'confirmed';
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f103","role":"authenticated"}', true);
DO $$
DECLARE v text := pg_temp.visto();
BEGIN
  IF v IS DISTINCT FROM 'Loja X 1870|Corte X 1870@00000000-0000-4000-8000-00000000f110|Pro X 1870@00000000-0000-4000-8000-00000000f110' THEN
    RAISE EXCEPTION 'cliente A devia continuar vendo a loja X pelo agendamento cancelado; viu %', v;
  END IF;
END $$;
RESET ROLE;

-- 4) cliente B (legado user_id): só o que é dele
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f104","role":"authenticated"}', true);
DO $$
DECLARE v text := pg_temp.visto();
BEGIN
  IF v IS DISTINCT FROM 'Loja Y 1870|Corte Y 1870@00000000-0000-4000-8000-00000000f111|Pro Y 1870@00000000-0000-4000-8000-00000000f111' THEN
    RAISE EXCEPTION 'cliente B devia ver só loja, serviço e profissional da loja Y; viu %', v;
  END IF;
END $$;
RESET ROLE;

-- 5) cliente C: ficha na loja Y, mas nenhum agendamento: nada
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f105","role":"authenticated"}', true);
DO $$
DECLARE v text := pg_temp.visto();
BEGIN
  IF v IS DISTINCT FROM '||' THEN
    RAISE EXCEPTION 'cliente C sem agendamento não pode ver nada; viu %', v;
  END IF;
END $$;
RESET ROLE;

-- 5b) usuário D, fichas nas duas lojas (um vínculo em cada): vê as duas
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f106","role":"authenticated"}', true);
DO $$
DECLARE v text := pg_temp.visto();
BEGIN
  IF v IS DISTINCT FROM 'Loja X 1870;Loja Y 1870|Corte X 1870@00000000-0000-4000-8000-00000000f110;Corte Y 1870@00000000-0000-4000-8000-00000000f111|Pro X 1870@00000000-0000-4000-8000-00000000f110;Pro Y 1870@00000000-0000-4000-8000-00000000f111' THEN
    RAISE EXCEPTION 'usuário D devia ver as duas lojas; viu %', v;
  END IF;
END $$;
RESET ROLE;

-- 5c) profissional da loja X (membro, não cliente): nada pelas views, apesar
-- do agendamento sem cliente na loja dele
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f107","role":"authenticated"}', true);
DO $$
DECLARE v text := pg_temp.visto();
BEGIN
  IF v IS DISTINCT FROM '||' THEN
    RAISE EXCEPTION 'o profissional (não cliente) não pode ver nada pelas views; viu %', v;
  END IF;
END $$;
RESET ROLE;

-- 6) a dona da loja X (equipe, não cliente): nada pelas views
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f101","role":"authenticated"}', true);
DO $$
DECLARE v text := pg_temp.visto();
BEGIN
  IF v IS DISTINCT FROM '||' THEN
    RAISE EXCEPTION 'a dona (sem agendamento como cliente) não pode ver nada pelas views; viu %', v;
  END IF;
END $$;
RESET ROLE;

-- 7) anon: sem privilégio em nenhuma das três
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
DO $$
DECLARE v text; v_lidas int := 0;
BEGIN
  FOREACH v IN ARRAY ARRAY['public.client_booked_shops', 'public.client_booked_services', 'public.client_booked_professionals'] LOOP
    BEGIN
      EXECUTE format('SELECT 1 FROM %s LIMIT 1', v);
      v_lidas := v_lidas + 1;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END LOOP;
  IF v_lidas <> 0 THEN
    RAISE EXCEPTION 'anon leu % das views do cliente', v_lidas;
  END IF;
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE 'lojas, serviços e profissionais dos agendamentos do cliente OK'; END $$;
ROLLBACK;
