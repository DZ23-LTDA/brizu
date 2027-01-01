-- Verificação da fila de espera por papel (migração 20261124001630). Roda numa
-- transação e DESFAZ tudo. Só em banco local: npm run test:db-local (roda como
-- supabase_admin para fazer SET SESSION AUTHORIZATION authenticator — como a
-- API; com session_user = postgres o is_shop_staff libera tudo e a prova não
-- valeria).
--
-- Prova: a recepção LÊ e ATUALIZA a fila da própria loja; o membro de OUTRA
-- loja não lê nem escreve; anon não lê nem escreve.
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
    IF SQLSTATE = codigo THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'FALHOU: esperado SQLSTATE % em: %', codigo, q;
END $f$;

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-fila@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000000e2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'recepcao-fila@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000000e3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-outra@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000000e4', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gerente-outra@teste.invalid', now(), now(), now());

INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000e1', 'Fila A', 'verif-fila-a', 'active'),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000e3', 'Fila B', 'verif-fila-b', 'active');

INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000e2', 'reception'),
  ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000e4', 'manager');

INSERT INTO public.clients (id, shop_id, name, phone) VALUES
  ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000a1', 'Cliente da fila', '+5511900000001');

INSERT INTO public.barber_waiting_list (shop_id, client_id, window_start, window_end)
VALUES ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1',
        now() + interval '1 hour', now() + interval '2 hours');

-- sessão como a da API
SET SESSION AUTHORIZATION authenticator;

-- 1) recepção da loja A: lê e atualiza a fila da própria loja
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000000e2"}', true);
DO $recepcao$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM public.barber_waiting_list WHERE shop_id = '00000000-0000-4000-8000-0000000000a1';
  IF n <> 1 THEN RAISE EXCEPTION 'FALHOU: recepção vê % linhas da fila da própria loja (esperado 1)', n; END IF;
  UPDATE public.barber_waiting_list SET notes = 'recepção confirmou'
   WHERE shop_id = '00000000-0000-4000-8000-0000000000a1';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'FALHOU: UPDATE da recepção afetou % linhas (esperado 1)', n; END IF;
  RAISE NOTICE 'recepção lê e atualiza a fila da própria loja: OK';
END $recepcao$;

-- 2) gerente da loja B: nada da loja A
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000000e4"}', true);
DO $outra$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM public.barber_waiting_list WHERE shop_id = '00000000-0000-4000-8000-0000000000a1';
  IF n <> 0 THEN RAISE EXCEPTION 'FALHOU: membro de outra loja vê % linhas da fila (esperado 0)', n; END IF;
  UPDATE public.barber_waiting_list SET notes = 'invasão'
   WHERE shop_id = '00000000-0000-4000-8000-0000000000a1';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'FALHOU: membro de outra loja atualizou % linhas (esperado 0)', n; END IF;
  RAISE NOTICE 'membro de outra loja não lê nem atualiza: OK';
END $outra$;
SELECT pg_temp.deve_falhar($q$
  INSERT INTO public.barber_waiting_list (shop_id, client_id, window_start, window_end)
  VALUES ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1',
          now() + interval '3 hours', now() + interval '4 hours')$q$, '42501');
RESET ROLE;

-- 3) anon: nada
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
DO $anon$
DECLARE n int;
BEGIN
  BEGIN
    SELECT count(*) INTO n FROM public.barber_waiting_list;
  EXCEPTION WHEN insufficient_privilege THEN n := 0;
  END;
  IF n <> 0 THEN RAISE EXCEPTION 'FALHOU: anon vê % linhas da fila (esperado 0)', n; END IF;
  RAISE NOTICE 'anon não lê a fila: OK';
END $anon$;
SELECT pg_temp.deve_falhar($q$
  INSERT INTO public.barber_waiting_list (shop_id, client_id, window_start, window_end)
  VALUES ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1',
          now() + interval '5 hours', now() + interval '6 hours')$q$, '42501');
RESET ROLE;

RESET SESSION AUTHORIZATION;

-- a nota da recepção ficou gravada (lida pelo superusuário)
DO $confere$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.barber_waiting_list
                  WHERE shop_id = '00000000-0000-4000-8000-0000000000a1'
                    AND notes = 'recepção confirmou') THEN
    RAISE EXCEPTION 'FALHOU: a atualização da recepção não ficou gravada';
  END IF;
END $confere$;

ROLLBACK;
