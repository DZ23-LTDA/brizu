-- Verificação de dz23_pay_commissions por papel (migração 20261124001790).
-- Roda numa transação e DESFAZ tudo. Só em banco local: npm run test:db-local
-- (roda como supabase_admin para fazer SET SESSION AUTHORIZATION authenticator,
-- como a API; com session_user = postgres o is_shop_primary_owner libera tudo
-- e a prova não valeria).
--
-- Prova (chamada direta, como pelo PostgREST):
--   * dona da loja A paga comissão pendente da A (caso feliz) e o paid_at de
--     quem já estava pago fica como estava;
--   * dona de OUTRA loja, gerente da própria A, super_admin da plataforma sem
--     vínculo e usuário sem vínculo: recusados (42501), nada muda;
--   * dona de A e de C misturando comissões das duas numa chamada: recusada
--     inteira, nada muda;
--   * comissão cancelada: recusada (22023);
--   * anon não executa (42501).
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
-- recusa pela AUTORIZAÇÃO (não por outro 42501, como "shop is read-only": a
-- função antiga deixava o super_admin passar na autorização e só o barrava
-- depois, na loja só leitura; sem o motivo exato a prova não distinguiria)
CREATE FUNCTION pg_temp.deve_recusar(q text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE q;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '42501' AND SQLERRM = 'commission selection not authorized' THEN RETURN; END IF;
    RAISE EXCEPTION 'FALHOU: recusa errada (% %) em: %', SQLSTATE, SQLERRM, q;
  END;
  RAISE EXCEPTION 'FALHOU: esperada recusa de autorização em: %', q;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.deve_falhar(text, text) TO authenticated, anon;
GRANT EXECUTE ON FUNCTION pg_temp.deve_recusar(text) TO authenticated;

-- e1 dona de A e de C; e2 dona de B; e3 gerente da A; e4 super_admin sem vínculo; e5 sem vínculo
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-0000000179e1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-comissao@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000179e2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-outra-comissao@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000179e3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gerente-comissao@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000179e4', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'plataforma-comissao@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000000179e5', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sem-vinculo-comissao@teste.invalid', now(), now(), now());

INSERT INTO public.user_roles (user_id, role) VALUES
  ('00000000-0000-4000-8000-0000000179e4', 'super_admin');

INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000179a1', '00000000-0000-4000-8000-0000000179e1', 'Comissão A', 'verif-comissao-a', 'active'),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000179a2', '00000000-0000-4000-8000-0000000179e2', 'Comissão B', 'verif-comissao-b', 'active'),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000000179a3', '00000000-0000-4000-8000-0000000179e1', 'Comissão C', 'verif-comissao-c', 'active');

INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-0000000179a1', '00000000-0000-4000-8000-0000000179e3', 'manager');

INSERT INTO public.professionals (id, shop_id, name) VALUES
  ('00000000-0000-4000-8000-0000000179b1', '00000000-0000-4000-8000-0000000179a1', 'Prof A'),
  ('00000000-0000-4000-8000-0000000179b2', '00000000-0000-4000-8000-0000000179a2', 'Prof B'),
  ('00000000-0000-4000-8000-0000000179b3', '00000000-0000-4000-8000-0000000179a3', 'Prof C');

-- c1, c2 pendentes da A; c3 já paga da A (paid_at fixo); c4 cancelada da A;
-- c5 pendente da B; c6 pendente da C (mesma dona da A)
INSERT INTO public.commissions (id, shop_id, professional_id, amount, status, paid_at) VALUES
  ('00000000-0000-4000-8000-0000000179c1', '00000000-0000-4000-8000-0000000179a1', '00000000-0000-4000-8000-0000000179b1', 10, 'pending', NULL),
  ('00000000-0000-4000-8000-0000000179c2', '00000000-0000-4000-8000-0000000179a1', '00000000-0000-4000-8000-0000000179b1', 20, 'pending', NULL),
  ('00000000-0000-4000-8000-0000000179c3', '00000000-0000-4000-8000-0000000179a1', '00000000-0000-4000-8000-0000000179b1', 30, 'paid', '2026-01-01T12:00:00Z'),
  ('00000000-0000-4000-8000-0000000179c4', '00000000-0000-4000-8000-0000000179a1', '00000000-0000-4000-8000-0000000179b1', 40, 'canceled', NULL),
  ('00000000-0000-4000-8000-0000000179c5', '00000000-0000-4000-8000-0000000179a2', '00000000-0000-4000-8000-0000000179b2', 50, 'pending', NULL),
  ('00000000-0000-4000-8000-0000000179c6', '00000000-0000-4000-8000-0000000179a3', '00000000-0000-4000-8000-0000000179b3', 60, 'pending', NULL);

-- desde a 20261124003555 ela só roda por dentro de brizu_pagar_comissoes. Aqui ganha permissão, até o ROLLBACK, para provar as regras dela
GRANT EXECUTE ON FUNCTION private.dz23_pay_commissions(uuid[]) TO authenticated;

-- sessão como a da API
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

-- 1) recusas: ninguém além da dona da A paga comissão da A
-- dona de OUTRA loja
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000179e2"}', true);
SELECT pg_temp.deve_recusar(
  $q$SELECT * FROM private.dz23_pay_commissions(ARRAY['00000000-0000-4000-8000-0000000179c1']::uuid[])$q$);
-- gerente da própria A (pagar comissão é da dona, como na RLS de commissions)
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000179e3"}', true);
SELECT pg_temp.deve_recusar(
  $q$SELECT * FROM private.dz23_pay_commissions(ARRAY['00000000-0000-4000-8000-0000000179c1']::uuid[])$q$);
-- super_admin da plataforma, sem vínculo com a loja
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000179e4"}', true);
SELECT pg_temp.deve_recusar(
  $q$SELECT * FROM private.dz23_pay_commissions(ARRAY['00000000-0000-4000-8000-0000000179c1']::uuid[])$q$);
SELECT pg_temp.deve_recusar(
  $q$SELECT * FROM private.dz23_pay_commissions(ARRAY['00000000-0000-4000-8000-0000000179c5']::uuid[])$q$);
-- usuário sem vínculo
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000179e5"}', true);
SELECT pg_temp.deve_recusar(
  $q$SELECT * FROM private.dz23_pay_commissions(ARRAY['00000000-0000-4000-8000-0000000179c1']::uuid[])$q$);

-- 2) dona da A e da C: misturar as duas lojas numa chamada recusa tudo;
--    id de outra dona no meio (c5) também; id que não existe também
SELECT set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-0000000179e1"}', true);
SELECT pg_temp.deve_recusar(
  $q$SELECT * FROM private.dz23_pay_commissions(ARRAY['00000000-0000-4000-8000-0000000179c1','00000000-0000-4000-8000-0000000179c6']::uuid[])$q$);
SELECT pg_temp.deve_recusar(
  $q$SELECT * FROM private.dz23_pay_commissions(ARRAY['00000000-0000-4000-8000-0000000179c1','00000000-0000-4000-8000-0000000179c5']::uuid[])$q$);
SELECT pg_temp.deve_recusar(
  $q$SELECT * FROM private.dz23_pay_commissions(ARRAY['00000000-0000-4000-8000-0000000179c1','00000000-0000-4000-8000-00000000dead']::uuid[])$q$);
-- cancelada no meio: recusa tudo
SELECT pg_temp.deve_falhar(
  $q$SELECT * FROM private.dz23_pay_commissions(ARRAY['00000000-0000-4000-8000-0000000179c1','00000000-0000-4000-8000-0000000179c4']::uuid[])$q$, '22023');
-- lista vazia
SELECT pg_temp.deve_falhar(
  $q$SELECT * FROM private.dz23_pay_commissions(ARRAY[]::uuid[])$q$, '22023');

-- 3) caso feliz: a dona da A paga c1, c2 e c3 (c3 já paga mantém o paid_at)
DO $feliz$
DECLARE n int; preservado timestamptz;
BEGIN
  SELECT count(*) INTO n FROM private.dz23_pay_commissions(ARRAY[
    '00000000-0000-4000-8000-0000000179c1','00000000-0000-4000-8000-0000000179c2',
    '00000000-0000-4000-8000-0000000179c3']::uuid[]) r WHERE r.status = 'paid';
  IF n <> 3 THEN RAISE EXCEPTION 'FALHOU: dona pagou % (esperado 3)', n; END IF;
  SELECT c.paid_at INTO preservado FROM public.commissions c
   WHERE c.id = '00000000-0000-4000-8000-0000000179c3';
  IF preservado IS DISTINCT FROM '2026-01-01T12:00:00Z'::timestamptz THEN
    RAISE EXCEPTION 'FALHOU: paid_at de quem já estava pago mudou para %', preservado;
  END IF;
  RAISE NOTICE 'dona paga as comissões da própria loja: OK';
END $feliz$;

-- 4) anon não executa
RESET ROLE;
SET LOCAL ROLE anon;
SELECT pg_temp.deve_falhar(
  $q$SELECT * FROM private.dz23_pay_commissions(ARRAY['00000000-0000-4000-8000-0000000179c5']::uuid[])$q$, '42501');

-- 5) estado final (como o dono do banco): só c1 e c2 mudaram; B e C seguem pendentes,
--    a cancelada segue cancelada
RESET ROLE;
RESET SESSION AUTHORIZATION;
DO $estado$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.id, c.status FROM public.commissions c
     WHERE c.id IN ('00000000-0000-4000-8000-0000000179c4','00000000-0000-4000-8000-0000000179c5',
                    '00000000-0000-4000-8000-0000000179c6')
  LOOP
    IF (r.id = '00000000-0000-4000-8000-0000000179c4' AND r.status <> 'canceled')
       OR (r.id <> '00000000-0000-4000-8000-0000000179c4' AND r.status <> 'pending') THEN
      RAISE EXCEPTION 'FALHOU: % ficou % depois das recusas', r.id, r.status;
    END IF;
  END LOOP;
END $estado$;

DO $fim$ BEGIN RAISE NOTICE 'pagar-comissoes-so-dona: OK'; END $fim$;

ROLLBACK;
