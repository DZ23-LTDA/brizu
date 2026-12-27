-- REQ-TOTP-05 no banco (migração 20261124002100): o papel super_admin da PRÓPRIA
-- sessão só vale com o segundo fator (claim aal = 'aal2').
--
-- Roda como supabase_admin para fazer SET SESSION AUTHORIZATION authenticator,
-- como a API (PostgREST): com session_user = postgres o has_role libera tudo e
-- a prova não valeria (ver scripts/test-db-local.mjs).
--
-- Prova, pelo papel e JWT de cada pessoa:
--   * super_admin com aal1, e sem a claim aal: has_role/is_super_admin falsos;
--     não lê nem grava newsletter_subscribers (policy só de super_admin); não lê o
--     modelo de WhatsApp de uma loja da qual não é membro (leitura entre
--     lojas); não muda a loja dos outros (UPDATE direto em shops);
--     (dz23_can_manage_beauty_schedule também passou ao has_role, mas só vale
--     para lojas 'salao'/'estetica', que a constraint shops_motor_brizu hoje
--     não permite criar: não há como exercitá-la aqui);
--   * o MESMO super_admin com aal2: tudo isso volta a valer (exceto shops, que
--     nunca foi do super_admin pela RLS);
--   * os outros papéis não mudam: a dona com aal1 lê o modelo da própria loja,
--     muda a própria loja e o has_role do papel dela (owner) vale; não lê a
--     outra loja;
--   * o servidor (service_role) segue vendo o papel super_admin sem aal.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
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
-- grava e devolve o SQLSTATE (ou 'ok'), sem abortar a transação
CREATE FUNCTION pg_temp.tenta(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE _sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END $f$;
CREATE FUNCTION pg_temp.linhas(_sql text) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE n bigint;
BEGIN
  EXECUTE _sql;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.tenta(text), pg_temp.linhas(text)
  TO authenticated, service_role;

-- a1 super_admin sem vínculo com loja; a2 dona da loja A; a3 dona da loja B
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-0000002100a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'plataforma-aal2@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000002100a2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-a-aal2@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-0000002100a3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-b-aal2@teste.invalid', now(), now(), now());
INSERT INTO public.user_roles (user_id, role) VALUES
  ('00000000-0000-4000-8000-0000002100a1', 'super_admin'),
  ('00000000-0000-4000-8000-0000002100a2', 'owner')
ON CONFLICT DO NOTHING;
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000002100b1', '00000000-0000-4000-8000-0000002100a2', 'Loja A aal2', 'loja-a-aal2', 'active'),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-0000002100b2', '00000000-0000-4000-8000-0000002100a3', 'Loja B aal2', 'loja-b-aal2', 'active');
INSERT INTO public.whatsapp_templates (id, shop_id, name, body) VALUES
  ('00000000-0000-4000-8000-0000002100c1', '00000000-0000-4000-8000-0000002100b1', 'modelo A', 'oi A'),
  ('00000000-0000-4000-8000-0000002100c2', '00000000-0000-4000-8000-0000002100b2', 'modelo B', 'oi B');
INSERT INTO public.newsletter_subscribers (email, source) VALUES ('prova-aal2@teste.invalid', 'antes');

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

-- 1) super_admin com aal1 (só a senha)
SELECT set_config('request.jwt.claims', json_build_object(
  'sub', '00000000-0000-4000-8000-0000002100a1', 'role', 'authenticated', 'aal', 'aal1')::text, true);
SELECT pg_temp.confere(NOT public.has_role('00000000-0000-4000-8000-0000002100a1', 'super_admin'), 'aal1: has_role devia ser falso');
SELECT pg_temp.confere(NOT public.is_super_admin('00000000-0000-4000-8000-0000002100a1'), 'aal1: is_super_admin devia ser falso');
SELECT pg_temp.confere((SELECT count(*) FROM public.newsletter_subscribers WHERE email = 'prova-aal2@teste.invalid') = 0, 'aal1: leu newsletter_subscribers');
SELECT pg_temp.confere(pg_temp.linhas($$UPDATE public.newsletter_subscribers SET source = 'invadido' WHERE email = 'prova-aal2@teste.invalid'$$) = 0, 'aal1: mudou newsletter_subscribers');
SELECT pg_temp.confere(pg_temp.tenta($$INSERT INTO public.newsletter_subscribers (email) VALUES ('prova-aal2-novo@teste.invalid')$$) = '42501', 'aal1: gravou newsletter_subscribers');
SELECT pg_temp.confere((SELECT count(*) FROM public.whatsapp_templates WHERE id = '00000000-0000-4000-8000-0000002100c2') = 0, 'aal1: leu o modelo de outra loja');
SELECT pg_temp.confere(pg_temp.linhas($$UPDATE public.shops SET name = 'invadida' WHERE id = '00000000-0000-4000-8000-0000002100b2'$$) = 0, 'aal1: mudou a loja dos outros');

-- 2) super_admin SEM a claim aal (NULL também nega)
SELECT set_config('request.jwt.claims', json_build_object(
  'sub', '00000000-0000-4000-8000-0000002100a1', 'role', 'authenticated')::text, true);
SELECT pg_temp.confere(NOT public.has_role('00000000-0000-4000-8000-0000002100a1', 'super_admin'), 'sem aal: has_role devia ser falso');
SELECT pg_temp.confere((SELECT count(*) FROM public.newsletter_subscribers WHERE email = 'prova-aal2@teste.invalid') = 0, 'sem aal: leu newsletter_subscribers');

-- 3) o MESMO super_admin com aal2
SELECT set_config('request.jwt.claims', json_build_object(
  'sub', '00000000-0000-4000-8000-0000002100a1', 'role', 'authenticated', 'aal', 'aal2')::text, true);
SELECT pg_temp.confere(public.has_role('00000000-0000-4000-8000-0000002100a1', 'super_admin'), 'aal2: has_role devia ser verdadeiro');
SELECT pg_temp.confere(public.is_super_admin('00000000-0000-4000-8000-0000002100a1'), 'aal2: is_super_admin devia ser verdadeiro');
SELECT pg_temp.confere((SELECT count(*) FROM public.newsletter_subscribers WHERE email = 'prova-aal2@teste.invalid') = 1, 'aal2: não leu newsletter_subscribers');
SELECT pg_temp.confere(pg_temp.linhas($$UPDATE public.newsletter_subscribers SET source = 'depois' WHERE email = 'prova-aal2@teste.invalid'$$) = 1, 'aal2: não mudou newsletter_subscribers');
SELECT pg_temp.confere((SELECT count(*) FROM public.whatsapp_templates WHERE id = '00000000-0000-4000-8000-0000002100c2') = 1, 'aal2: não leu o modelo de outra loja');
-- shops nunca foi do super_admin pela RLS (a plataforma muda lojas pelo servidor)
SELECT pg_temp.confere(pg_temp.linhas($$UPDATE public.shops SET name = 'invadida' WHERE id = '00000000-0000-4000-8000-0000002100b2'$$) = 0, 'aal2: mudou a loja dos outros pela RLS');
-- o papel de OUTRA pessoa não conta para quem chama
SELECT pg_temp.confere(NOT public.has_role('00000000-0000-4000-8000-0000002100a2', 'owner'), 'aal2: viu o papel de outra pessoa');

-- 4) os outros papéis não mudam: a dona A com aal1
SELECT set_config('request.jwt.claims', json_build_object(
  'sub', '00000000-0000-4000-8000-0000002100a2', 'role', 'authenticated', 'aal', 'aal1')::text, true);
SELECT pg_temp.confere(public.has_role('00000000-0000-4000-8000-0000002100a2', 'owner'), 'dona aal1: has_role(owner) devia valer');
SELECT pg_temp.confere((SELECT count(*) FROM public.whatsapp_templates WHERE id = '00000000-0000-4000-8000-0000002100c1') = 1, 'dona aal1: não leu o modelo da própria loja');
SELECT pg_temp.confere((SELECT count(*) FROM public.whatsapp_templates WHERE id = '00000000-0000-4000-8000-0000002100c2') = 0, 'dona aal1: leu o modelo da outra loja');
SELECT pg_temp.confere(pg_temp.linhas($$UPDATE public.shops SET name = 'Loja A renomeada' WHERE id = '00000000-0000-4000-8000-0000002100b1'$$) = 1, 'dona aal1: não mudou a própria loja');
SELECT pg_temp.confere(pg_temp.linhas($$UPDATE public.shops SET name = 'invadida' WHERE id = '00000000-0000-4000-8000-0000002100b2'$$) = 0, 'dona aal1: mudou a loja dos outros');
SELECT pg_temp.confere((SELECT count(*) FROM public.newsletter_subscribers WHERE email = 'prova-aal2@teste.invalid') = 0, 'dona aal1: leu newsletter_subscribers');

-- 4b) lock_appointment_actor_scope recebe o ator por parâmetro: nenhuma sessão
--      de usuário a executa direto (só postgres; os chamadores passam auth.uid()
--      ou rodam como service_role depois da guarda do servidor). A dona tentando
--      se passar pela dona de B é recusada pela PERMISSÃO.
SELECT pg_temp.confere(pg_temp.tenta($$SELECT public.lock_appointment_actor_scope(
  '00000000-0000-4000-8000-0000002100a3', '00000000-0000-4000-8000-0000002100b2', gen_random_uuid())$$) = '42501',
  'authenticated executou lock_appointment_actor_scope com o ator de outra pessoa');

-- 5) o servidor (service_role) segue vendo o papel, sem aal
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT pg_temp.confere(public.has_role('00000000-0000-4000-8000-0000002100a1', 'super_admin'), 'service_role: has_role devia ser verdadeiro');
SELECT pg_temp.confere(public.is_super_admin('00000000-0000-4000-8000-0000002100a1'), 'service_role: is_super_admin devia ser verdadeiro');

RESET ROLE;
RESET SESSION AUTHORIZATION;
ROLLBACK;
