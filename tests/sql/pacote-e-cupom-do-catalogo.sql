-- A11 da auditoria de 25/12 (migração 20261124003371): o cupom nasce sem uso, e o pacote não se vende por INSERT direto
-- (20261124003157). O ataque é o INSERT pela API com valores escolhidos: 999 sessões, validade de 2099, cupom "já usado".
-- A contraprova tira a guarda do cupom e mostra o ataque passando.
-- Roda como supabase_admin (SET SESSION AUTHORIZATION, ver scripts/test-db-local.mjs). Transação desfeita no fim.
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE FUNCTION pg_temp.tenta(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE _sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.tenta(text) TO authenticated;

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-0000003371a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-3371@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000003371a3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gerente-3371@teste.invalid', now(), now(), now());
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000003371b1', '00000000-0000-4000-8000-0000003371a1', 'Prova 3371 A', 'prova-3371-a', 'active', now() + interval '10 days');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-0000003371b1', '00000000-0000-4000-8000-0000003371a3', 'manager');
INSERT INTO public.clients (id, shop_id, name, phone) VALUES
  ('00000000-0000-4000-8000-0000003371c1', '00000000-0000-4000-8000-0000003371b1', 'Cliente A', '+5511900003371');
-- catálogo sem serviço ligado: o gatilho que o exige não é o assunto aqui
SET LOCAL session_replication_role = replica;
INSERT INTO public.service_packages (id, shop_id, name, price_cents, validity_days, total_sessions, active) VALUES
  ('00000000-0000-4000-8000-0000003371d1', '00000000-0000-4000-8000-0000003371b1', 'Com validade', 10000, 30, 5, true);
-- um pacote já vendido, alvo das alterações do item 2
INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions) VALUES
  ('00000000-0000-4000-8000-0000003371b1', '00000000-0000-4000-8000-0000003371c1', '00000000-0000-4000-8000-0000003371d1', 5);
SET LOCAL session_replication_role = origin;

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-0000003371a3","role":"authenticated"}', true);

-- 1) vender pacote por INSERT direto, com sessões e validade escolhidas: recusado (a venda é por brizu_vender_pacote)
SELECT pg_temp.confere(pg_temp.tenta(
  $q$INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, expires_at) VALUES
     ('00000000-0000-4000-8000-0000003371b1', '00000000-0000-4000-8000-0000003371c1',
      '00000000-0000-4000-8000-0000003371d1', 999, '2099-01-01')$q$) LIKE 'permission denied for table%',
  'a gerência vendeu pacote por INSERT direto');

-- 2) cupom nasce sem uso, mesmo pedindo outra coisa
INSERT INTO public.coupons (id, shop_id, code, kind, value, max_uses, used_count) VALUES
  ('00000000-0000-4000-8000-0000003371f1', '00000000-0000-4000-8000-0000003371b1', 'PROVA3371', 'percent', 10, 5, -100);
SELECT pg_temp.confere((SELECT used_count = 0 FROM public.coupons WHERE id = '00000000-0000-4000-8000-0000003371f1'),
  'o cupom nasceu com usos escolhidos por quem o criou');

-- e depois de criados: no cupom o uso não muda pela API; o pacote não é gravável (cancelar é brizu_cancelar_pacote, 20261124003583)
SELECT pg_temp.confere(pg_temp.tenta(t.comando) LIKE t.esperado, t.comando)
  FROM (VALUES
    ('UPDATE public.client_packages SET total_sessions = 999', 'permission denied for table%'),
    ('UPDATE public.client_packages SET sessions_used = 0', 'permission denied for table%'),
    ('UPDATE public.client_packages SET expires_at = NULL', 'permission denied for table%'),
    ('UPDATE public.client_packages SET status = ''canceled''', 'permission denied for table%'),
    ('UPDATE public.coupons SET used_count = -100', 'coupon_audit_fields_are_immutable')
  ) AS t(comando, esperado);

-- 3) o servidor não é tocado: ele grava o que mandar (importação, correção)
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
INSERT INTO public.coupons (id, shop_id, code, kind, value, max_uses, used_count) VALUES
  ('00000000-0000-4000-8000-0000003371f3', '00000000-0000-4000-8000-0000003371b1', 'PROVA3371C', 'percent', 10, 5, 2);
RESET ROLE;
RESET SESSION AUTHORIZATION;
SELECT pg_temp.confere((SELECT used_count = 2 FROM public.coupons WHERE id = '00000000-0000-4000-8000-0000003371f3'),
  'a guarda mexeu na gravação do servidor');

-- 4) contraprova: sem a guarda, o ataque passa
ALTER TABLE public.coupons DISABLE TRIGGER coupons_00_nasce_sem_uso;
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-0000003371a3","role":"authenticated"}', true);
INSERT INTO public.coupons (id, shop_id, code, kind, value, max_uses, used_count) VALUES
  ('00000000-0000-4000-8000-0000003371f2', '00000000-0000-4000-8000-0000003371b1', 'PROVA3371B', 'percent', 10, 5, 4);
SELECT pg_temp.confere((SELECT used_count = 4 FROM public.coupons WHERE id = '00000000-0000-4000-8000-0000003371f2'),
  'a contraprova não reproduziu o ataque: o teste não prova a guarda');

RESET ROLE;
RESET SESSION AUTHORIZATION;
ROLLBACK;
