-- Verificação de brizu_clientes_com_clube por papel (migração 20261124001720).
-- Roda numa transação e DESFAZ tudo. Só em banco local: npm run test:db-local
-- (roda como supabase_admin para fazer SET SESSION AUTHORIZATION authenticator,
-- como a API; com session_user = postgres o is_shop_staff libera tudo e a prova
-- não valeria).
--
-- Prova: a RECEPÇÃO (e a dona) da loja A vê QUAIS clientes têm clube ativo na
-- loja A, só os ids; assinatura pausada ou de outra loja não entra; o gerente
-- de OUTRA loja, um usuário logado sem vínculo e o anon são recusados; a RLS de
-- subscriptions está fechada para o navegador (20261124003144; antes, só a RLS a fechava para a recepção).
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
  ('00000000-0000-4000-8000-0000000017e1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-clube@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000017e2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'recepcao-clube@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000017e3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-outra-clube@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000017e4', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gerente-outra-clube@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000017e5', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sem-vinculo-clube@teste.invalid', now(), now(), now());

INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017e1', 'Clube A', 'verif-clube-a', 'active'),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000017a2', '00000000-0000-4000-8000-0000000017e3', 'Clube B', 'verif-clube-b', 'active');

INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017e2', 'reception'),
  ('00000000-0000-4000-8000-0000000017a2', '00000000-0000-4000-8000-0000000017e4', 'manager');

-- c1: clube ativo na A; c2: pausado na A; c3: sem período pago; c4: cliente da B com clube ativo na B
INSERT INTO public.clients (id, shop_id, name, phone) VALUES
  ('00000000-0000-4000-8000-0000000017c1', '00000000-0000-4000-8000-0000000017a1', 'Ativa', '+5511900001701'),
  ('00000000-0000-4000-8000-0000000017c2', '00000000-0000-4000-8000-0000000017a1', 'Pausada', '+5511900001702'),
  ('00000000-0000-4000-8000-0000000017c3', '00000000-0000-4000-8000-0000000017a1', 'Sem período', '+5511900001703'),
  ('00000000-0000-4000-8000-0000000017c4', '00000000-0000-4000-8000-0000000017a2', 'Da outra', '+5511900001704'),
  -- c5: hoje é cliente da B, mas tem assinatura ativa antiga na A (cliente movido)
  ('00000000-0000-4000-8000-0000000017c5', '00000000-0000-4000-8000-0000000017a1', 'Movida', '+5511900001705');

-- o clube vale pelo período pago (20261124003486)
WITH nova AS (
  INSERT INTO public.subscriptions (shop_id, client_id, plan_name, price_cents, status, ancora) VALUES
    ('00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017c1', 'Clube', 9000, 'active', current_date - 5),
    ('00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017c2', 'Clube', 9000, 'paused', current_date - 5),
    ('00000000-0000-4000-8000-0000000017a2', '00000000-0000-4000-8000-0000000017c4', 'Clube', 9000, 'active', current_date - 5),
    ('00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017c5', 'Clube', 9000, 'active', current_date - 5)
  RETURNING id, ancora, price_cents)
INSERT INTO private.periodos_do_clube (id, subscription_id, numero, inicio, fim, valor_cents, forma)
SELECT gen_random_uuid(), n.id, 1, n.ancora, n.ancora + 30, n.price_cents, 'pix' FROM nova n;
-- c3: assinatura antiga, sem período pago, não conta como clube
INSERT INTO public.subscriptions (shop_id, client_id, plan_name, status) VALUES
  ('00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017c3', 'Clube', 'active');
-- c5 muda para a loja B depois da assinatura (o caminho que o banco permite)
UPDATE public.clients SET shop_id = '00000000-0000-4000-8000-0000000017a2'
 WHERE id = '00000000-0000-4000-8000-0000000017c5';

-- sessão como a da API
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

-- 1) recepção da loja A: vê só o c1 (ativo, desta loja); pausado, sem período pago e
--    cliente de outra loja ficam de fora, mesmo pedidos
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000017e2"}', true);
DO $recepcao$
DECLARE ids uuid[]; n int;
BEGIN
  SELECT array_agg(x ORDER BY x) INTO ids FROM public.brizu_clientes_com_clube(
    '00000000-0000-4000-8000-0000000017a1',
    ARRAY['00000000-0000-4000-8000-0000000017c1','00000000-0000-4000-8000-0000000017c2',
          '00000000-0000-4000-8000-0000000017c3','00000000-0000-4000-8000-0000000017c4',
          '00000000-0000-4000-8000-0000000017c5']::uuid[]) x;
  IF ids IS DISTINCT FROM ARRAY['00000000-0000-4000-8000-0000000017c1']::uuid[] THEN
    RAISE EXCEPTION 'FALHOU: recepção recebeu % (esperado só o c1)', ids;
  END IF;
  -- subscriptions fechada para o navegador (20261124003144: sem privilégio nenhum para authenticated): a
  -- leitura direta dá 42501; só a função SECURITY DEFINER acima enxerga a tabela
  BEGIN
    SELECT count(*) INTO n FROM public.subscriptions WHERE shop_id = '00000000-0000-4000-8000-0000000017a1';
    RAISE EXCEPTION 'FALHOU: recepção leu % assinaturas direto (esperado 42501)', n;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RAISE NOTICE 'recepção vê só quem tem clube ativo nesta loja, sem ler assinaturas: OK';
END $recepcao$;

-- 2) a dona da loja A também vê o c1
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000017e1"}', true);
DO $dona$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM public.brizu_clientes_com_clube(
    '00000000-0000-4000-8000-0000000017a1', ARRAY['00000000-0000-4000-8000-0000000017c1']::uuid[]);
  IF n <> 1 THEN RAISE EXCEPTION 'FALHOU: dona recebeu % (esperado 1)', n; END IF;
END $dona$;

-- 3) gerente de OUTRA loja e usuário sem vínculo: recusados (42501)
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000017e4"}', true);
SELECT pg_temp.deve_falhar(
  $q$SELECT * FROM public.brizu_clientes_com_clube('00000000-0000-4000-8000-0000000017a1',
     ARRAY['00000000-0000-4000-8000-0000000017c1']::uuid[])$q$, '42501');
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000017e5"}', true);
SELECT pg_temp.deve_falhar(
  $q$SELECT * FROM public.brizu_clientes_com_clube('00000000-0000-4000-8000-0000000017a1',
     ARRAY['00000000-0000-4000-8000-0000000017c1']::uuid[])$q$, '42501');

-- 4) lista grande demais: recusada
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000017e2"}', true);
SELECT pg_temp.deve_falhar(
  $q$SELECT * FROM public.brizu_clientes_com_clube('00000000-0000-4000-8000-0000000017a1',
     (SELECT array_agg(gen_random_uuid()) FROM generate_series(1, 501)))$q$, '22023');

-- 5) anon não executa
RESET ROLE;
SET LOCAL ROLE anon;
SELECT pg_temp.deve_falhar(
  $q$SELECT * FROM public.brizu_clientes_com_clube('00000000-0000-4000-8000-0000000017a1',
     ARRAY['00000000-0000-4000-8000-0000000017c1']::uuid[])$q$, '42501');

DO $fim$ BEGIN RAISE NOTICE 'clientes-com-clube: OK'; END $fim$;

ROLLBACK;
