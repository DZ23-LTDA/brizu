-- Verificação por papel de is_shop_manager estrito (migração 20261124001730).
-- Roda numa transação e DESFAZ tudo. Só em banco local: npm run test:db-local
-- (roda como supabase_admin para fazer SET SESSION AUTHORIZATION authenticator,
-- como a API).
--
-- Cobre as 23 superfícies que dependem de is_shop_manager: 19 políticas em 13
-- tabelas (uma leitura, uma alteração e uma inclusão em cada tabela) e as 4
-- funções (salvar_expediente_cas, dz23_start_club_subscription,
-- dz23_set_club_subscription_status e redeem_reward_safe, esta pelo servidor).
-- Desde a 20261124003140 o navegador não executa mais as duas do clube (REVOKE de
-- authenticated, sem chamador): o corpo delas é provado como o servidor (service_role, com a
-- pessoa no token) e a matriz confere que as 18 rotinas sem chamador não têm EXECUTE para
-- authenticated nem anon (papel "catalogo").
--
-- Prova (matriz fechada: qualquer célula diferente do esperado derruba):
--   * super_admin da plataforma sem vínculo com a loja: recusado em tudo;
--   * super_admin que é só recepção da loja: igual à recepção (o papel de
--     plataforma não soma nada);
--   * dona, membro owner, admin e gerente da loja: passam;
--   * recepção, profissional e cliente: como antes do lote (só o que outras
--     políticas já davam);
--   * dona e gerente de OUTRA loja: nunca passam.
-- Cada tentativa roda num sub-bloco desfeito, então uma não interfere na outra.
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

-- executa q e devolve 'ok:<linhas>' ou 'erro:<SQLSTATE>', sempre desfazendo o efeito
CREATE FUNCTION pg_temp.tentar(q text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE n bigint;
BEGIN
  BEGIN
    EXECUTE q;
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE EXCEPTION USING ERRCODE = 'BZ999', MESSAGE = 'ok:' || n;
  EXCEPTION
    WHEN SQLSTATE 'BZ999' THEN RETURN SQLERRM;
    WHEN OTHERS THEN RETURN 'erro:' || SQLSTATE;
  END;
END $f$;

CREATE TEMP TABLE superficie (ordem int, nome text, q text) ON COMMIT DROP;
CREATE TEMP TABLE resultado (papel text, nome text, valor text) ON COMMIT DROP;
CREATE TEMP TABLE pessoa (papel text PRIMARY KEY, id uuid) ON COMMIT DROP;

CREATE FUNCTION pg_temp.rodar(_papel text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE s record;
BEGIN
  FOR s IN SELECT * FROM superficie ORDER BY ordem LOOP
    INSERT INTO resultado VALUES (_papel, s.nome, pg_temp.tentar(s.q));
  END LOOP;
END $f$;

-- roda q como o servidor (service_role) com a pessoa no token, para provar o CORPO de uma função
-- que o navegador não executa mais (REVOKE de authenticated na 20261124003140)
CREATE FUNCTION pg_temp.como_servidor(_sub uuid, q text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN _sub IS NULL THEN '{"role":"service_role"}'
         ELSE json_build_object('role', 'service_role', 'sub', _sub)::text END, true);
  RETURN pg_temp.tentar(q);
END $f$;

GRANT EXECUTE ON FUNCTION pg_temp.tentar(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION pg_temp.como_servidor(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION pg_temp.rodar(text) TO authenticated, service_role;
GRANT SELECT ON superficie, pessoa TO authenticated, service_role;
GRANT INSERT ON resultado TO authenticated, service_role;

INSERT INTO pessoa VALUES
  ('dona',             '00000000-0000-4000-8000-000000173001'),
  ('membro_owner',     '00000000-0000-4000-8000-000000173002'),
  ('admin',            '00000000-0000-4000-8000-000000173003'),
  ('gerente',          '00000000-0000-4000-8000-000000173004'),
  ('recepcao',         '00000000-0000-4000-8000-000000173005'),
  ('profissional',     '00000000-0000-4000-8000-000000173006'),
  ('cliente',          '00000000-0000-4000-8000-000000173007'),
  ('super_admin',      '00000000-0000-4000-8000-000000173008'),
  ('super_recepcao',   '00000000-0000-4000-8000-000000173009'),
  ('dona_outra',       '00000000-0000-4000-8000-00000017300a'),
  ('gerente_outra',    '00000000-0000-4000-8000-00000017300b');

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'verif-1730-' || papel || '@teste.invalid', now(), now(), now()
  FROM pessoa;

INSERT INTO public.user_roles (user_id, role) VALUES
  ('00000000-0000-4000-8000-000000173008', 'super_admin'),
  ('00000000-0000-4000-8000-000000173009', 'super_admin');

-- loja A (a da prova) e loja B (a "outra")
INSERT INTO public.shops (id, owner_id, name, slug, plan_status) VALUES
  ('00000000-0000-4000-8000-0000001730a1', '00000000-0000-4000-8000-000000173001', 'Gerencia A', 'verif-1730-a', 'active'),
  ('00000000-0000-4000-8000-0000001730b1', '00000000-0000-4000-8000-00000017300a', 'Gerencia B', 'verif-1730-b', 'active');

INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-0000001730a1', '00000000-0000-4000-8000-000000173002', 'owner'),
  ('00000000-0000-4000-8000-0000001730a1', '00000000-0000-4000-8000-000000173003', 'admin'),
  ('00000000-0000-4000-8000-0000001730a1', '00000000-0000-4000-8000-000000173004', 'manager'),
  ('00000000-0000-4000-8000-0000001730a1', '00000000-0000-4000-8000-000000173005', 'reception'),
  ('00000000-0000-4000-8000-0000001730a1', '00000000-0000-4000-8000-000000173006', 'professional'),
  ('00000000-0000-4000-8000-0000001730a1', '00000000-0000-4000-8000-000000173009', 'reception'),
  ('00000000-0000-4000-8000-0000001730b1', '00000000-0000-4000-8000-00000017300b', 'manager');

-- uma linha de cada tabela na loja A (gravadas pelo servidor da prova)
INSERT INTO public.clients (id, shop_id, name, phone, user_id) VALUES
  ('00000000-0000-4000-8000-0000001730c1', '00000000-0000-4000-8000-0000001730a1', 'Cliente 1730', '+5511900001730',
   '00000000-0000-4000-8000-000000173007');
INSERT INTO public.subscription_plans (id, shop_id, name, active, price_cents) VALUES
  ('00000000-0000-4000-8000-0000001730c2', '00000000-0000-4000-8000-0000001730a1', 'Plano 1730', true, 9900);
INSERT INTO public.subscriptions (id, shop_id, client_id, plan_name, status, price_cents) VALUES
  ('00000000-0000-4000-8000-0000001730c3', '00000000-0000-4000-8000-0000001730a1',
   '00000000-0000-4000-8000-0000001730c1', 'Plano 1730', 'active', 9900);
INSERT INTO public.appointment_reminders (id, shop_id, name, template) VALUES
  ('00000000-0000-4000-8000-0000001730c4', '00000000-0000-4000-8000-0000001730a1', 'Lembrete 1730', 'Oi {nome}');
INSERT INTO public.client_groups (id, shop_id, name) VALUES
  ('00000000-0000-4000-8000-0000001730c5', '00000000-0000-4000-8000-0000001730a1', 'Grupo 1730');
INSERT INTO public.coupons (id, shop_id, code, value) VALUES
  ('00000000-0000-4000-8000-0000001730c6', '00000000-0000-4000-8000-0000001730a1', 'VERIF1730', 10);
INSERT INTO public.equipment (id, shop_id, name) VALUES
  ('00000000-0000-4000-8000-0000001730c7', '00000000-0000-4000-8000-0000001730a1', 'Cadeira 1730');
INSERT INTO public.nps_responses (id, shop_id, score) VALUES
  ('00000000-0000-4000-8000-0000001730c8', '00000000-0000-4000-8000-0000001730a1', 9);
INSERT INTO public.service_categories (id, shop_id, name) VALUES
  ('00000000-0000-4000-8000-0000001730c9', '00000000-0000-4000-8000-0000001730a1', 'Categoria 1730');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES
  ('00000000-0000-4000-8000-0000001730ce', '00000000-0000-4000-8000-0000001730a1', 'Corte 1730', 50, 30);
INSERT INTO public.service_packages (id, shop_id, name, service_ids) VALUES
  ('00000000-0000-4000-8000-0000001730ca', '00000000-0000-4000-8000-0000001730a1', 'Pacote 1730', ARRAY['00000000-0000-4000-8000-0000001730ce']::uuid[]);
INSERT INTO public.shop_news (id, shop_id, title) VALUES
  ('00000000-0000-4000-8000-0000001730cb', '00000000-0000-4000-8000-0000001730a1', 'Novidade 1730');
INSERT INTO public.shop_reviews (id, shop_id, author_name, rating) VALUES
  ('00000000-0000-4000-8000-0000001730cc', '00000000-0000-4000-8000-0000001730a1', 'Autor 1730', 5);
INSERT INTO public.suppliers (id, shop_id, name) VALUES
  ('00000000-0000-4000-8000-0000001730cd', '00000000-0000-4000-8000-0000001730a1', 'Fornecedor 1730');
-- expediente da loja A: o da prova é o dia 1
INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
VALUES ('00000000-0000-4000-8000-0000001730a1', 1, '09:00', '18:00', false)
ON CONFLICT DO NOTHING;

-- O gatilho que valida os serviços do pacote consulta public.services como
-- quem chama: para quem não vê os serviços da loja ele falharia (23514) ANTES
-- da política, e a célula não provaria nada sobre autorização. Desligado só
-- dentro desta transação (o ROLLBACK do fim o religa).
ALTER TABLE public.service_packages DISABLE TRIGGER service_packages_validate_services;

-- As superfícies (A = loja da prova).
INSERT INTO superficie (ordem, nome, q) VALUES
  (10, 'appointment_reminders ler',   $q$SELECT 1 FROM public.appointment_reminders WHERE id = '00000000-0000-4000-8000-0000001730c4'$q$),
  (11, 'appointment_reminders alterar', $q$UPDATE public.appointment_reminders SET name = name || '.' WHERE id = '00000000-0000-4000-8000-0000001730c4'$q$),
  (12, 'appointment_reminders incluir', $q$INSERT INTO public.appointment_reminders (shop_id, name, template) VALUES ('00000000-0000-4000-8000-0000001730a1', 'Novo', 'x')$q$),
  (13, 'appointment_reminders apagar', $q$DELETE FROM public.appointment_reminders WHERE id = '00000000-0000-4000-8000-0000001730c4'$q$),
  (20, 'business_hours ler',          $q$SELECT 1 FROM public.business_hours WHERE shop_id = '00000000-0000-4000-8000-0000001730a1' AND weekday = 1$q$),
  (21, 'business_hours alterar',      $q$UPDATE public.business_hours SET opens_at = '08:00' WHERE shop_id = '00000000-0000-4000-8000-0000001730a1' AND weekday = 1$q$),
  (22, 'business_hours incluir',      $q$INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed) VALUES ('00000000-0000-4000-8000-0000001730a1', 6, '09:00', '12:00', false) ON CONFLICT (shop_id, weekday) DO NOTHING$q$),
  (23, 'business_hours apagar',       $q$DELETE FROM public.business_hours WHERE shop_id = '00000000-0000-4000-8000-0000001730a1' AND weekday = 1$q$),
  (30, 'client_groups ler',           $q$SELECT 1 FROM public.client_groups WHERE id = '00000000-0000-4000-8000-0000001730c5'$q$),
  (31, 'client_groups alterar',       $q$UPDATE public.client_groups SET name = name || '.' WHERE id = '00000000-0000-4000-8000-0000001730c5'$q$),
  (32, 'client_groups incluir',       $q$INSERT INTO public.client_groups (shop_id, name) VALUES ('00000000-0000-4000-8000-0000001730a1', 'Novo')$q$),
  (40, 'coupons ler',                 $q$SELECT 1 FROM public.coupons WHERE id = '00000000-0000-4000-8000-0000001730c6'$q$),
  (41, 'coupons alterar',             $q$UPDATE public.coupons SET value = 15 WHERE id = '00000000-0000-4000-8000-0000001730c6'$q$),
  (42, 'coupons incluir',             $q$INSERT INTO public.coupons (shop_id, code, value) VALUES ('00000000-0000-4000-8000-0000001730a1', 'NOVO1730', 5)$q$),
  (50, 'equipment ler',               $q$SELECT 1 FROM public.equipment WHERE id = '00000000-0000-4000-8000-0000001730c7'$q$),
  (51, 'equipment alterar',           $q$UPDATE public.equipment SET name = name || '.' WHERE id = '00000000-0000-4000-8000-0000001730c7'$q$),
  (52, 'equipment incluir',           $q$INSERT INTO public.equipment (shop_id, name) VALUES ('00000000-0000-4000-8000-0000001730a1', 'Novo')$q$),
  (60, 'nps_responses ler',           $q$SELECT 1 FROM public.nps_responses WHERE id = '00000000-0000-4000-8000-0000001730c8'$q$),
  (61, 'nps_responses alterar',       $q$UPDATE public.nps_responses SET score = 10 WHERE id = '00000000-0000-4000-8000-0000001730c8'$q$),
  (62, 'nps_responses incluir',       $q$INSERT INTO public.nps_responses (shop_id, score) VALUES ('00000000-0000-4000-8000-0000001730a1', 3)$q$),
  (70, 'service_categories ler',      $q$SELECT 1 FROM public.service_categories WHERE id = '00000000-0000-4000-8000-0000001730c9'$q$),
  (71, 'service_categories alterar',  $q$UPDATE public.service_categories SET name = name || '.' WHERE id = '00000000-0000-4000-8000-0000001730c9'$q$),
  (72, 'service_categories incluir',  $q$INSERT INTO public.service_categories (shop_id, name) VALUES ('00000000-0000-4000-8000-0000001730a1', 'Nova')$q$),
  (80, 'service_packages ler',        $q$SELECT 1 FROM public.service_packages WHERE id = '00000000-0000-4000-8000-0000001730ca'$q$),
  (81, 'service_packages alterar',    $q$UPDATE public.service_packages SET name = name || '.' WHERE id = '00000000-0000-4000-8000-0000001730ca'$q$),
  (82, 'service_packages incluir',    $q$INSERT INTO public.service_packages (shop_id, name, service_ids) VALUES ('00000000-0000-4000-8000-0000001730a1', 'Novo', ARRAY['00000000-0000-4000-8000-0000001730ce']::uuid[])$q$),
  (90, 'shop_news ler',               $q$SELECT 1 FROM public.shop_news WHERE id = '00000000-0000-4000-8000-0000001730cb'$q$),
  (91, 'shop_news alterar',           $q$UPDATE public.shop_news SET title = title || '.' WHERE id = '00000000-0000-4000-8000-0000001730cb'$q$),
  (92, 'shop_news incluir',           $q$INSERT INTO public.shop_news (shop_id, title) VALUES ('00000000-0000-4000-8000-0000001730a1', 'Nova')$q$),
  (100, 'shop_reviews ler',           $q$SELECT 1 FROM public.shop_reviews WHERE id = '00000000-0000-4000-8000-0000001730cc'$q$),
  (101, 'shop_reviews responder',     $q$UPDATE public.shop_reviews SET owner_reply = 'Obrigado' WHERE id = '00000000-0000-4000-8000-0000001730cc'$q$),
  (102, 'shop_reviews incluir',       $q$INSERT INTO public.shop_reviews (shop_id, author_name, rating) VALUES ('00000000-0000-4000-8000-0000001730a1', 'Outro', 1)$q$),
  (110, 'subscription_plans ler',     $q$SELECT 1 FROM public.subscription_plans WHERE id = '00000000-0000-4000-8000-0000001730c2'$q$),
  (111, 'subscription_plans alterar', $q$UPDATE public.subscription_plans SET name = name || '.' WHERE id = '00000000-0000-4000-8000-0000001730c2'$q$),
  (112, 'subscription_plans incluir', $q$INSERT INTO public.subscription_plans (shop_id, name, active, price_cents) VALUES ('00000000-0000-4000-8000-0000001730a1', 'Novo', true, 9900)$q$),
  (120, 'subscriptions ler',          $q$SELECT 1 FROM public.subscriptions WHERE id = '00000000-0000-4000-8000-0000001730c3'$q$),
  (121, 'subscriptions alterar',      $q$UPDATE public.subscriptions SET plan_name = plan_name WHERE id = '00000000-0000-4000-8000-0000001730c3'$q$),
  (122, 'subscriptions incluir',      $q$INSERT INTO public.subscriptions (shop_id, client_id, plan_name, price_cents) VALUES ('00000000-0000-4000-8000-0000001730a1', '00000000-0000-4000-8000-0000001730c1', 'Novo', 9900)$q$),
  (130, 'suppliers ler',              $q$SELECT 1 FROM public.suppliers WHERE id = '00000000-0000-4000-8000-0000001730cd'$q$),
  (131, 'suppliers alterar',          $q$UPDATE public.suppliers SET name = name || '.' WHERE id = '00000000-0000-4000-8000-0000001730cd'$q$),
  (132, 'suppliers incluir',          $q$INSERT INTO public.suppliers (shop_id, name) VALUES ('00000000-0000-4000-8000-0000001730a1', 'Novo')$q$),
  -- mudar a linha para a loja B (troca de loja) nunca passa por quem não é gerência de B
  (140, 'coupons mover para B',       $q$UPDATE public.coupons SET shop_id = '00000000-0000-4000-8000-0000001730b1' WHERE id = '00000000-0000-4000-8000-0000001730c6'$q$),
  (141, 'shop_news mover para B',     $q$UPDATE public.shop_news SET shop_id = '00000000-0000-4000-8000-0000001730b1' WHERE id = '00000000-0000-4000-8000-0000001730cb'$q$),
  -- guarda de quem chama: logado como X, perguntar se a DONA (outra pessoa) é gerência
  (150, 'is_shop_manager(A, dona) pela API', $q$SELECT 1 WHERE public.is_shop_manager('00000000-0000-4000-8000-0000001730a1', '00000000-0000-4000-8000-000000173001')$q$),
  (151, 'is_shop_manager(A, gerente) pela API', $q$SELECT 1 WHERE public.is_shop_manager('00000000-0000-4000-8000-0000001730a1', '00000000-0000-4000-8000-000000173004')$q$),
  -- funções
  (200, 'fn salvar_expediente_cas',   $q$SELECT public.salvar_expediente_cas('00000000-0000-4000-8000-0000001730a1', '[]'::jsonb)$q$);

-- a regra em si (sessão do servidor, que pode perguntar por qualquer pessoa)
INSERT INTO resultado
SELECT p.papel, 'is_shop_manager(A)', public.is_shop_manager('00000000-0000-4000-8000-0000001730a1', p.id)::text
  FROM pessoa p;

-- cada papel como a API (authenticator -> authenticated)
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000173001"}', true);
SELECT pg_temp.rodar('dona');
SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000173002"}', true);
SELECT pg_temp.rodar('membro_owner');
SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000173003"}', true);
SELECT pg_temp.rodar('admin');
SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000173004"}', true);
SELECT pg_temp.rodar('gerente');
SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000173005"}', true);
SELECT pg_temp.rodar('recepcao');
SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000173006"}', true);
SELECT pg_temp.rodar('profissional');
SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000173007"}', true);
SELECT pg_temp.rodar('cliente');
SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000173008"}', true);
SELECT pg_temp.rodar('super_admin');
SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000173009"}', true);
SELECT pg_temp.rodar('super_recepcao');
SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-00000017300a"}', true);
SELECT pg_temp.rodar('dona_outra');
SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-00000017300b"}', true);
SELECT pg_temp.rodar('gerente_outra');
-- sem usuário no token (auth.uid() nulo)
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SELECT pg_temp.rodar('sem_usuario');

-- redeem_reward_safe: só o servidor executa; o usuário vem em p_created_by.
-- A recompensa não existe de propósito: passar da guarda dá P0002/23514, não 42501.
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
INSERT INTO resultado
SELECT p.papel, 'fn redeem_reward_safe', pg_temp.tentar(format(
  $q$SELECT * FROM public.redeem_reward_safe('00000000-0000-4000-8000-0000001730a1', '00000000-0000-4000-8000-0000001730c1',
     '00000000-0000-4000-8000-0000001730ff', NULL, NULL, %L)$q$, p.id))
  FROM pessoa p;


-- As duas funções do clube: o navegador (authenticated) não as executa mais, então o CORPO é provado
-- como o servidor, com a pessoa no token (a guarda is_shop_manager do corpo vale para quando uma tela
-- voltar a usá-las e o GRANT voltar). Mesmas células de antes.
INSERT INTO resultado
SELECT p.papel, f.nome, pg_temp.como_servidor(p.id, f.q)
  FROM pessoa p
  CROSS JOIN (VALUES
    ('fn dz23_start_club_subscription', $q$SELECT public.dz23_start_club_subscription('00000000-0000-4000-8000-0000001730a1', '00000000-0000-4000-8000-0000001730c1', '00000000-0000-4000-8000-0000001730c2')$q$),
    ('fn dz23_set_club_subscription_status', $q$SELECT public.dz23_set_club_subscription_status('00000000-0000-4000-8000-0000001730c3', 'paused')$q$)
  ) AS f(nome, q);
INSERT INTO resultado
SELECT 'sem_usuario', f.nome, pg_temp.como_servidor(NULL, f.q)
  FROM (VALUES
    ('fn dz23_start_club_subscription', $q$SELECT public.dz23_start_club_subscription('00000000-0000-4000-8000-0000001730a1', '00000000-0000-4000-8000-0000001730c1', '00000000-0000-4000-8000-0000001730c2')$q$),
    ('fn dz23_set_club_subscription_status', $q$SELECT public.dz23_set_club_subscription_status('00000000-0000-4000-8000-0000001730c3', 'paused')$q$)
  ) AS f(nome, q);

-- as 18 rotinas sem chamador (20261124003140): o navegador não executa nenhuma
INSERT INTO resultado
SELECT 'catalogo', 'authenticated sem EXECUTE ' || p.proname,
       (NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
        AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'))::text
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.proname IN ('beauty_onboarding_readiness', 'complete_beauty_onboarding',
         'dz23_beauty_record_eye_service', 'dz23_beauty_record_nail_extension',
         'dz23_beauty_record_nail_service', 'dz23_beauty_record_procedure',
         'dz23_queue_whatsapp_message', 'dz23_reconcile_whatsapp_campaign_delivery',
         'dz23_record_cash_entry', 'dz23_replace_professional_schedule',
         'dz23_save_beauty_professional_profile', 'dz23_set_client_archived',
         'dz23_set_club_subscription_status', 'dz23_start_club_subscription',
         'dz23_whatsapp_conversation_action',
         'check_slot_conflict', 'request_refund', 'create_shop_with_owner');

RESET ROLE;
RESET SESSION AUTHORIZATION;

-- a matriz esperada (célula a célula). Gerada da prova rodando com a função
-- estrita e conferida contra a anterior: só super_admin e super_recepcao mudaram.
-- Depois a 20261124002710 deu à recepção a leitura dos lembretes (decisão de
-- 02/12: a recepção mantém os lembretes; só a gestão edita): recepcao e
-- super_recepcao em 'appointment_reminders ler' passaram de ok:0 a ok:1.
CREATE TEMP TABLE esperado (papel text, nome text, valor text) ON COMMIT DROP;
INSERT INTO esperado (papel, nome, valor) VALUES
  ('admin', 'appointment_reminders alterar', 'ok:1'),
  ('cliente', 'appointment_reminders alterar', 'ok:0'),
  ('dona', 'appointment_reminders alterar', 'ok:1'),
  ('dona_outra', 'appointment_reminders alterar', 'ok:0'),
  ('gerente', 'appointment_reminders alterar', 'ok:1'),
  ('gerente_outra', 'appointment_reminders alterar', 'ok:0'),
  ('membro_owner', 'appointment_reminders alterar', 'ok:1'),
  ('profissional', 'appointment_reminders alterar', 'ok:0'),
  ('recepcao', 'appointment_reminders alterar', 'ok:0'),
  ('sem_usuario', 'appointment_reminders alterar', 'ok:0'),
  ('super_admin', 'appointment_reminders alterar', 'ok:0'),
  ('super_recepcao', 'appointment_reminders alterar', 'ok:0'),
  ('admin', 'appointment_reminders apagar', 'ok:1'),
  ('cliente', 'appointment_reminders apagar', 'ok:0'),
  ('dona', 'appointment_reminders apagar', 'ok:1'),
  ('dona_outra', 'appointment_reminders apagar', 'ok:0'),
  ('gerente', 'appointment_reminders apagar', 'ok:1'),
  ('gerente_outra', 'appointment_reminders apagar', 'ok:0'),
  ('membro_owner', 'appointment_reminders apagar', 'ok:1'),
  ('profissional', 'appointment_reminders apagar', 'ok:0'),
  ('recepcao', 'appointment_reminders apagar', 'ok:0'),
  ('sem_usuario', 'appointment_reminders apagar', 'ok:0'),
  ('super_admin', 'appointment_reminders apagar', 'ok:0'),
  ('super_recepcao', 'appointment_reminders apagar', 'ok:0'),
  ('admin', 'appointment_reminders incluir', 'ok:1'),
  ('cliente', 'appointment_reminders incluir', 'erro:42501'),
  ('dona', 'appointment_reminders incluir', 'ok:1'),
  ('dona_outra', 'appointment_reminders incluir', 'erro:42501'),
  ('gerente', 'appointment_reminders incluir', 'ok:1'),
  ('gerente_outra', 'appointment_reminders incluir', 'erro:42501'),
  ('membro_owner', 'appointment_reminders incluir', 'ok:1'),
  ('profissional', 'appointment_reminders incluir', 'erro:42501'),
  ('recepcao', 'appointment_reminders incluir', 'erro:42501'),
  ('sem_usuario', 'appointment_reminders incluir', 'erro:42501'),
  ('super_admin', 'appointment_reminders incluir', 'erro:42501'),
  ('super_recepcao', 'appointment_reminders incluir', 'erro:42501'),
  ('admin', 'appointment_reminders ler', 'ok:1'),
  ('cliente', 'appointment_reminders ler', 'ok:0'),
  ('dona', 'appointment_reminders ler', 'ok:1'),
  ('dona_outra', 'appointment_reminders ler', 'ok:0'),
  ('gerente', 'appointment_reminders ler', 'ok:1'),
  ('gerente_outra', 'appointment_reminders ler', 'ok:0'),
  ('membro_owner', 'appointment_reminders ler', 'ok:1'),
  ('profissional', 'appointment_reminders ler', 'ok:0'),
  ('recepcao', 'appointment_reminders ler', 'ok:1'),
  ('sem_usuario', 'appointment_reminders ler', 'ok:0'),
  ('super_admin', 'appointment_reminders ler', 'ok:0'),
  ('super_recepcao', 'appointment_reminders ler', 'ok:1'),
  ('admin', 'business_hours alterar', 'ok:1'),
  ('cliente', 'business_hours alterar', 'ok:0'),
  ('dona', 'business_hours alterar', 'ok:1'),
  ('dona_outra', 'business_hours alterar', 'ok:0'),
  ('gerente', 'business_hours alterar', 'ok:1'),
  ('gerente_outra', 'business_hours alterar', 'ok:0'),
  ('membro_owner', 'business_hours alterar', 'ok:1'),
  ('profissional', 'business_hours alterar', 'ok:0'),
  ('recepcao', 'business_hours alterar', 'ok:0'),
  ('sem_usuario', 'business_hours alterar', 'ok:0'),
  ('super_admin', 'business_hours alterar', 'ok:0'),
  ('super_recepcao', 'business_hours alterar', 'ok:0'),
  ('admin', 'business_hours apagar', 'ok:1'),
  ('cliente', 'business_hours apagar', 'ok:0'),
  ('dona', 'business_hours apagar', 'ok:1'),
  ('dona_outra', 'business_hours apagar', 'ok:0'),
  ('gerente', 'business_hours apagar', 'ok:1'),
  ('gerente_outra', 'business_hours apagar', 'ok:0'),
  ('membro_owner', 'business_hours apagar', 'ok:1'),
  ('profissional', 'business_hours apagar', 'ok:0'),
  ('recepcao', 'business_hours apagar', 'ok:0'),
  ('sem_usuario', 'business_hours apagar', 'ok:0'),
  ('super_admin', 'business_hours apagar', 'ok:0'),
  ('super_recepcao', 'business_hours apagar', 'ok:0'),
  ('admin', 'business_hours incluir', 'ok:1'),
  ('cliente', 'business_hours incluir', 'erro:42501'),
  ('dona', 'business_hours incluir', 'ok:1'),
  ('dona_outra', 'business_hours incluir', 'erro:42501'),
  ('gerente', 'business_hours incluir', 'ok:1'),
  ('gerente_outra', 'business_hours incluir', 'erro:42501'),
  ('membro_owner', 'business_hours incluir', 'ok:1'),
  ('profissional', 'business_hours incluir', 'erro:42501'),
  ('recepcao', 'business_hours incluir', 'erro:42501'),
  ('sem_usuario', 'business_hours incluir', 'erro:42501'),
  ('super_admin', 'business_hours incluir', 'erro:42501'),
  ('super_recepcao', 'business_hours incluir', 'erro:42501'),
  ('admin', 'business_hours ler', 'ok:1'),
  ('cliente', 'business_hours ler', 'ok:0'),
  ('dona', 'business_hours ler', 'ok:1'),
  ('dona_outra', 'business_hours ler', 'ok:0'),
  ('gerente', 'business_hours ler', 'ok:1'),
  ('gerente_outra', 'business_hours ler', 'ok:0'),
  ('membro_owner', 'business_hours ler', 'ok:1'),
  ('profissional', 'business_hours ler', 'ok:1'),
  ('recepcao', 'business_hours ler', 'ok:1'),
  ('sem_usuario', 'business_hours ler', 'ok:0'),
  ('super_admin', 'business_hours ler', 'ok:0'),
  ('super_recepcao', 'business_hours ler', 'ok:1'),
  ('admin', 'client_groups alterar', 'ok:1'),
  ('cliente', 'client_groups alterar', 'ok:0'),
  ('dona', 'client_groups alterar', 'ok:1'),
  ('dona_outra', 'client_groups alterar', 'ok:0'),
  ('gerente', 'client_groups alterar', 'ok:1'),
  ('gerente_outra', 'client_groups alterar', 'ok:0'),
  ('membro_owner', 'client_groups alterar', 'ok:1'),
  ('profissional', 'client_groups alterar', 'ok:0'),
  ('recepcao', 'client_groups alterar', 'ok:0'),
  ('sem_usuario', 'client_groups alterar', 'ok:0'),
  ('super_admin', 'client_groups alterar', 'ok:0'),
  ('super_recepcao', 'client_groups alterar', 'ok:0'),
  ('admin', 'client_groups incluir', 'ok:1'),
  ('cliente', 'client_groups incluir', 'erro:42501'),
  ('dona', 'client_groups incluir', 'ok:1'),
  ('dona_outra', 'client_groups incluir', 'erro:42501'),
  ('gerente', 'client_groups incluir', 'ok:1'),
  ('gerente_outra', 'client_groups incluir', 'erro:42501'),
  ('membro_owner', 'client_groups incluir', 'ok:1'),
  ('profissional', 'client_groups incluir', 'erro:42501'),
  ('recepcao', 'client_groups incluir', 'erro:42501'),
  ('sem_usuario', 'client_groups incluir', 'erro:42501'),
  ('super_admin', 'client_groups incluir', 'erro:42501'),
  ('super_recepcao', 'client_groups incluir', 'erro:42501'),
  ('admin', 'client_groups ler', 'ok:1'),
  ('cliente', 'client_groups ler', 'ok:0'),
  ('dona', 'client_groups ler', 'ok:1'),
  ('dona_outra', 'client_groups ler', 'ok:0'),
  ('gerente', 'client_groups ler', 'ok:1'),
  ('gerente_outra', 'client_groups ler', 'ok:0'),
  ('membro_owner', 'client_groups ler', 'ok:1'),
  ('profissional', 'client_groups ler', 'ok:0'),
  ('recepcao', 'client_groups ler', 'ok:1'),
  ('sem_usuario', 'client_groups ler', 'ok:0'),
  ('super_admin', 'client_groups ler', 'ok:0'),
  ('super_recepcao', 'client_groups ler', 'ok:1'),
  ('admin', 'coupons alterar', 'ok:1'),
  ('cliente', 'coupons alterar', 'ok:0'),
  ('dona', 'coupons alterar', 'ok:1'),
  ('dona_outra', 'coupons alterar', 'ok:0'),
  ('gerente', 'coupons alterar', 'ok:1'),
  ('gerente_outra', 'coupons alterar', 'ok:0'),
  ('membro_owner', 'coupons alterar', 'ok:1'),
  ('profissional', 'coupons alterar', 'ok:0'),
  ('recepcao', 'coupons alterar', 'ok:0'),
  ('sem_usuario', 'coupons alterar', 'ok:0'),
  ('super_admin', 'coupons alterar', 'ok:0'),
  ('super_recepcao', 'coupons alterar', 'ok:0'),
  ('admin', 'coupons incluir', 'ok:1'),
  ('cliente', 'coupons incluir', 'erro:42501'),
  ('dona', 'coupons incluir', 'ok:1'),
  ('dona_outra', 'coupons incluir', 'erro:42501'),
  ('gerente', 'coupons incluir', 'ok:1'),
  ('gerente_outra', 'coupons incluir', 'erro:42501'),
  ('membro_owner', 'coupons incluir', 'ok:1'),
  ('profissional', 'coupons incluir', 'erro:42501'),
  ('recepcao', 'coupons incluir', 'erro:42501'),
  ('sem_usuario', 'coupons incluir', 'erro:42501'),
  ('super_admin', 'coupons incluir', 'erro:42501'),
  ('super_recepcao', 'coupons incluir', 'erro:42501'),
  ('admin', 'coupons ler', 'ok:1'),
  ('cliente', 'coupons ler', 'ok:0'),
  ('dona', 'coupons ler', 'ok:1'),
  ('dona_outra', 'coupons ler', 'ok:0'),
  ('gerente', 'coupons ler', 'ok:1'),
  ('gerente_outra', 'coupons ler', 'ok:0'),
  ('membro_owner', 'coupons ler', 'ok:1'),
  ('profissional', 'coupons ler', 'ok:0'),
  ('recepcao', 'coupons ler', 'ok:0'),
  ('sem_usuario', 'coupons ler', 'ok:0'),
  ('super_admin', 'coupons ler', 'ok:0'),
  ('super_recepcao', 'coupons ler', 'ok:0'),
  ('admin', 'coupons mover para B', 'erro:42501'),
  ('cliente', 'coupons mover para B', 'ok:0'),
  ('dona', 'coupons mover para B', 'erro:42501'),
  ('dona_outra', 'coupons mover para B', 'ok:0'),
  ('gerente', 'coupons mover para B', 'erro:42501'),
  ('gerente_outra', 'coupons mover para B', 'ok:0'),
  ('membro_owner', 'coupons mover para B', 'erro:42501'),
  ('profissional', 'coupons mover para B', 'ok:0'),
  ('recepcao', 'coupons mover para B', 'ok:0'),
  ('sem_usuario', 'coupons mover para B', 'ok:0'),
  ('super_admin', 'coupons mover para B', 'ok:0'),
  ('super_recepcao', 'coupons mover para B', 'ok:0'),
  ('admin', 'equipment alterar', 'ok:1'),
  ('cliente', 'equipment alterar', 'ok:0'),
  ('dona', 'equipment alterar', 'ok:1'),
  ('dona_outra', 'equipment alterar', 'ok:0'),
  ('gerente', 'equipment alterar', 'ok:1'),
  ('gerente_outra', 'equipment alterar', 'ok:0'),
  ('membro_owner', 'equipment alterar', 'ok:1'),
  ('profissional', 'equipment alterar', 'ok:0'),
  ('recepcao', 'equipment alterar', 'ok:0'),
  ('sem_usuario', 'equipment alterar', 'ok:0'),
  ('super_admin', 'equipment alterar', 'ok:0'),
  ('super_recepcao', 'equipment alterar', 'ok:0'),
  ('admin', 'equipment incluir', 'ok:1'),
  ('cliente', 'equipment incluir', 'erro:42501'),
  ('dona', 'equipment incluir', 'ok:1'),
  ('dona_outra', 'equipment incluir', 'erro:42501'),
  ('gerente', 'equipment incluir', 'ok:1'),
  ('gerente_outra', 'equipment incluir', 'erro:42501'),
  ('membro_owner', 'equipment incluir', 'ok:1'),
  ('profissional', 'equipment incluir', 'erro:42501'),
  ('recepcao', 'equipment incluir', 'erro:42501'),
  ('sem_usuario', 'equipment incluir', 'erro:42501'),
  ('super_admin', 'equipment incluir', 'erro:42501'),
  ('super_recepcao', 'equipment incluir', 'erro:42501'),
  ('admin', 'equipment ler', 'ok:1'),
  ('cliente', 'equipment ler', 'ok:0'),
  ('dona', 'equipment ler', 'ok:1'),
  ('dona_outra', 'equipment ler', 'ok:0'),
  ('gerente', 'equipment ler', 'ok:1'),
  ('gerente_outra', 'equipment ler', 'ok:0'),
  ('membro_owner', 'equipment ler', 'ok:1'),
  ('profissional', 'equipment ler', 'ok:0'),
  ('recepcao', 'equipment ler', 'ok:0'),
  ('sem_usuario', 'equipment ler', 'ok:0'),
  ('super_admin', 'equipment ler', 'ok:0'),
  ('super_recepcao', 'equipment ler', 'ok:0'),
  ('admin', 'fn dz23_set_club_subscription_status', 'ok:1'),
  ('cliente', 'fn dz23_set_club_subscription_status', 'erro:42501'),
  ('dona', 'fn dz23_set_club_subscription_status', 'ok:1'),
  ('dona_outra', 'fn dz23_set_club_subscription_status', 'erro:42501'),
  ('gerente', 'fn dz23_set_club_subscription_status', 'ok:1'),
  ('gerente_outra', 'fn dz23_set_club_subscription_status', 'erro:42501'),
  ('membro_owner', 'fn dz23_set_club_subscription_status', 'ok:1'),
  ('profissional', 'fn dz23_set_club_subscription_status', 'erro:42501'),
  ('recepcao', 'fn dz23_set_club_subscription_status', 'erro:42501'),
  ('sem_usuario', 'fn dz23_set_club_subscription_status', 'erro:42501'),
  ('super_admin', 'fn dz23_set_club_subscription_status', 'erro:42501'),
  ('super_recepcao', 'fn dz23_set_club_subscription_status', 'erro:42501'),
  ('admin', 'fn dz23_start_club_subscription', 'ok:1'),
  ('cliente', 'fn dz23_start_club_subscription', 'erro:42501'),
  ('dona', 'fn dz23_start_club_subscription', 'ok:1'),
  ('dona_outra', 'fn dz23_start_club_subscription', 'erro:42501'),
  ('gerente', 'fn dz23_start_club_subscription', 'ok:1'),
  ('gerente_outra', 'fn dz23_start_club_subscription', 'erro:42501'),
  ('membro_owner', 'fn dz23_start_club_subscription', 'ok:1'),
  ('profissional', 'fn dz23_start_club_subscription', 'erro:42501'),
  ('recepcao', 'fn dz23_start_club_subscription', 'erro:42501'),
  ('sem_usuario', 'fn dz23_start_club_subscription', 'erro:42501'),
  ('super_admin', 'fn dz23_start_club_subscription', 'erro:42501'),
  ('super_recepcao', 'fn dz23_start_club_subscription', 'erro:42501'),
  ('admin', 'fn redeem_reward_safe', 'erro:P0002'),
  ('cliente', 'fn redeem_reward_safe', 'erro:42501'),
  ('dona', 'fn redeem_reward_safe', 'erro:P0002'),
  ('dona_outra', 'fn redeem_reward_safe', 'erro:42501'),
  ('gerente', 'fn redeem_reward_safe', 'erro:P0002'),
  ('gerente_outra', 'fn redeem_reward_safe', 'erro:42501'),
  ('membro_owner', 'fn redeem_reward_safe', 'erro:P0002'),
  ('profissional', 'fn redeem_reward_safe', 'erro:42501'),
  ('recepcao', 'fn redeem_reward_safe', 'erro:42501'),
  ('super_admin', 'fn redeem_reward_safe', 'erro:42501'),
  ('super_recepcao', 'fn redeem_reward_safe', 'erro:42501'),
  ('admin', 'fn salvar_expediente_cas', 'ok:1'),
  ('cliente', 'fn salvar_expediente_cas', 'erro:42501'),
  ('dona', 'fn salvar_expediente_cas', 'ok:1'),
  ('dona_outra', 'fn salvar_expediente_cas', 'erro:42501'),
  ('gerente', 'fn salvar_expediente_cas', 'ok:1'),
  ('gerente_outra', 'fn salvar_expediente_cas', 'erro:42501'),
  ('membro_owner', 'fn salvar_expediente_cas', 'ok:1'),
  ('profissional', 'fn salvar_expediente_cas', 'erro:42501'),
  ('recepcao', 'fn salvar_expediente_cas', 'erro:42501'),
  ('sem_usuario', 'fn salvar_expediente_cas', 'erro:42501'),
  ('super_admin', 'fn salvar_expediente_cas', 'erro:42501'),
  ('super_recepcao', 'fn salvar_expediente_cas', 'erro:42501'),
  ('admin', 'is_shop_manager(A)', 'true'),
  ('cliente', 'is_shop_manager(A)', 'false'),
  ('dona', 'is_shop_manager(A)', 'true'),
  ('dona_outra', 'is_shop_manager(A)', 'false'),
  ('gerente', 'is_shop_manager(A)', 'true'),
  ('gerente_outra', 'is_shop_manager(A)', 'false'),
  ('membro_owner', 'is_shop_manager(A)', 'true'),
  ('profissional', 'is_shop_manager(A)', 'false'),
  ('recepcao', 'is_shop_manager(A)', 'false'),
  ('super_admin', 'is_shop_manager(A)', 'false'),
  ('super_recepcao', 'is_shop_manager(A)', 'false'),
  ('admin', 'is_shop_manager(A, dona) pela API', 'ok:0'),
  ('cliente', 'is_shop_manager(A, dona) pela API', 'ok:0'),
  ('dona', 'is_shop_manager(A, dona) pela API', 'ok:1'),
  ('dona_outra', 'is_shop_manager(A, dona) pela API', 'ok:0'),
  ('gerente', 'is_shop_manager(A, dona) pela API', 'ok:0'),
  ('gerente_outra', 'is_shop_manager(A, dona) pela API', 'ok:0'),
  ('membro_owner', 'is_shop_manager(A, dona) pela API', 'ok:0'),
  ('profissional', 'is_shop_manager(A, dona) pela API', 'ok:0'),
  ('recepcao', 'is_shop_manager(A, dona) pela API', 'ok:0'),
  ('sem_usuario', 'is_shop_manager(A, dona) pela API', 'ok:0'),
  ('super_admin', 'is_shop_manager(A, dona) pela API', 'ok:0'),
  ('super_recepcao', 'is_shop_manager(A, dona) pela API', 'ok:0'),
  ('admin', 'is_shop_manager(A, gerente) pela API', 'ok:0'),
  ('cliente', 'is_shop_manager(A, gerente) pela API', 'ok:0'),
  ('dona', 'is_shop_manager(A, gerente) pela API', 'ok:0'),
  ('dona_outra', 'is_shop_manager(A, gerente) pela API', 'ok:0'),
  ('gerente', 'is_shop_manager(A, gerente) pela API', 'ok:1'),
  ('gerente_outra', 'is_shop_manager(A, gerente) pela API', 'ok:0'),
  ('membro_owner', 'is_shop_manager(A, gerente) pela API', 'ok:0'),
  ('profissional', 'is_shop_manager(A, gerente) pela API', 'ok:0'),
  ('recepcao', 'is_shop_manager(A, gerente) pela API', 'ok:0'),
  ('sem_usuario', 'is_shop_manager(A, gerente) pela API', 'ok:0'),
  ('super_admin', 'is_shop_manager(A, gerente) pela API', 'ok:0'),
  ('super_recepcao', 'is_shop_manager(A, gerente) pela API', 'ok:0'),
  ('admin', 'nps_responses alterar', 'erro:42501'),
  ('cliente', 'nps_responses alterar', 'erro:42501'),
  ('dona', 'nps_responses alterar', 'erro:42501'),
  ('dona_outra', 'nps_responses alterar', 'erro:42501'),
  ('gerente', 'nps_responses alterar', 'erro:42501'),
  ('gerente_outra', 'nps_responses alterar', 'erro:42501'),
  ('membro_owner', 'nps_responses alterar', 'erro:42501'),
  ('profissional', 'nps_responses alterar', 'erro:42501'),
  ('recepcao', 'nps_responses alterar', 'erro:42501'),
  ('sem_usuario', 'nps_responses alterar', 'erro:42501'),
  ('super_admin', 'nps_responses alterar', 'erro:42501'),
  ('super_recepcao', 'nps_responses alterar', 'erro:42501'),
  ('admin', 'nps_responses incluir', 'erro:42501'),
  ('cliente', 'nps_responses incluir', 'erro:42501'),
  ('dona', 'nps_responses incluir', 'erro:42501'),
  ('dona_outra', 'nps_responses incluir', 'erro:42501'),
  ('gerente', 'nps_responses incluir', 'erro:42501'),
  ('gerente_outra', 'nps_responses incluir', 'erro:42501'),
  ('membro_owner', 'nps_responses incluir', 'erro:42501'),
  ('profissional', 'nps_responses incluir', 'erro:42501'),
  ('recepcao', 'nps_responses incluir', 'erro:42501'),
  ('sem_usuario', 'nps_responses incluir', 'erro:42501'),
  ('super_admin', 'nps_responses incluir', 'erro:42501'),
  ('super_recepcao', 'nps_responses incluir', 'erro:42501'),
  ('admin', 'nps_responses ler', 'ok:1'),
  ('cliente', 'nps_responses ler', 'ok:0'),
  ('dona', 'nps_responses ler', 'ok:1'),
  ('dona_outra', 'nps_responses ler', 'ok:0'),
  ('gerente', 'nps_responses ler', 'ok:1'),
  ('gerente_outra', 'nps_responses ler', 'ok:0'),
  ('membro_owner', 'nps_responses ler', 'ok:1'),
  ('profissional', 'nps_responses ler', 'ok:0'),
  ('recepcao', 'nps_responses ler', 'ok:0'),
  ('sem_usuario', 'nps_responses ler', 'ok:0'),
  ('super_admin', 'nps_responses ler', 'ok:0'),
  ('super_recepcao', 'nps_responses ler', 'ok:0'),
  ('admin', 'service_categories alterar', 'ok:1'),
  ('cliente', 'service_categories alterar', 'ok:0'),
  ('dona', 'service_categories alterar', 'ok:1'),
  ('dona_outra', 'service_categories alterar', 'ok:0'),
  ('gerente', 'service_categories alterar', 'ok:1'),
  ('gerente_outra', 'service_categories alterar', 'ok:0'),
  ('membro_owner', 'service_categories alterar', 'ok:1'),
  ('profissional', 'service_categories alterar', 'ok:0'),
  ('recepcao', 'service_categories alterar', 'ok:0'),
  ('sem_usuario', 'service_categories alterar', 'ok:0'),
  ('super_admin', 'service_categories alterar', 'ok:0'),
  ('super_recepcao', 'service_categories alterar', 'ok:0'),
  ('admin', 'service_categories incluir', 'ok:1'),
  ('cliente', 'service_categories incluir', 'erro:42501'),
  ('dona', 'service_categories incluir', 'ok:1'),
  ('dona_outra', 'service_categories incluir', 'erro:42501'),
  ('gerente', 'service_categories incluir', 'ok:1'),
  ('gerente_outra', 'service_categories incluir', 'erro:42501'),
  ('membro_owner', 'service_categories incluir', 'ok:1'),
  ('profissional', 'service_categories incluir', 'erro:42501'),
  ('recepcao', 'service_categories incluir', 'erro:42501'),
  ('sem_usuario', 'service_categories incluir', 'erro:42501'),
  ('super_admin', 'service_categories incluir', 'erro:42501'),
  ('super_recepcao', 'service_categories incluir', 'erro:42501'),
  ('admin', 'service_categories ler', 'ok:1'),
  ('cliente', 'service_categories ler', 'ok:0'),
  ('dona', 'service_categories ler', 'ok:1'),
  ('dona_outra', 'service_categories ler', 'ok:0'),
  ('gerente', 'service_categories ler', 'ok:1'),
  ('gerente_outra', 'service_categories ler', 'ok:0'),
  ('membro_owner', 'service_categories ler', 'ok:1'),
  ('profissional', 'service_categories ler', 'ok:0'),
  ('recepcao', 'service_categories ler', 'ok:0'),
  ('sem_usuario', 'service_categories ler', 'ok:0'),
  ('super_admin', 'service_categories ler', 'ok:0'),
  ('super_recepcao', 'service_categories ler', 'ok:0'),
  ('admin', 'service_packages alterar', 'ok:1'),
  ('cliente', 'service_packages alterar', 'ok:0'),
  ('dona', 'service_packages alterar', 'ok:1'),
  ('dona_outra', 'service_packages alterar', 'ok:0'),
  ('gerente', 'service_packages alterar', 'ok:1'),
  ('gerente_outra', 'service_packages alterar', 'ok:0'),
  ('membro_owner', 'service_packages alterar', 'ok:1'),
  ('profissional', 'service_packages alterar', 'ok:0'),
  ('recepcao', 'service_packages alterar', 'ok:0'),
  ('sem_usuario', 'service_packages alterar', 'ok:0'),
  ('super_admin', 'service_packages alterar', 'ok:0'),
  ('super_recepcao', 'service_packages alterar', 'ok:0'),
  ('admin', 'service_packages incluir', 'ok:1'),
  ('cliente', 'service_packages incluir', 'erro:42501'),
  ('dona', 'service_packages incluir', 'ok:1'),
  ('dona_outra', 'service_packages incluir', 'erro:42501'),
  ('gerente', 'service_packages incluir', 'ok:1'),
  ('gerente_outra', 'service_packages incluir', 'erro:42501'),
  ('membro_owner', 'service_packages incluir', 'ok:1'),
  ('profissional', 'service_packages incluir', 'erro:42501'),
  ('recepcao', 'service_packages incluir', 'erro:42501'),
  ('sem_usuario', 'service_packages incluir', 'erro:42501'),
  ('super_admin', 'service_packages incluir', 'erro:42501'),
  ('super_recepcao', 'service_packages incluir', 'erro:42501'),
  ('admin', 'service_packages ler', 'ok:1'),
  ('cliente', 'service_packages ler', 'ok:0'),
  ('dona', 'service_packages ler', 'ok:1'),
  ('dona_outra', 'service_packages ler', 'ok:0'),
  ('gerente', 'service_packages ler', 'ok:1'),
  ('gerente_outra', 'service_packages ler', 'ok:0'),
  ('membro_owner', 'service_packages ler', 'ok:1'),
  ('profissional', 'service_packages ler', 'ok:0'),
  ('recepcao', 'service_packages ler', 'ok:0'),
  ('sem_usuario', 'service_packages ler', 'ok:0'),
  ('super_admin', 'service_packages ler', 'ok:0'),
  ('super_recepcao', 'service_packages ler', 'ok:0'),
  ('admin', 'shop_news alterar', 'ok:1'),
  ('cliente', 'shop_news alterar', 'ok:0'),
  ('dona', 'shop_news alterar', 'ok:1'),
  ('dona_outra', 'shop_news alterar', 'ok:0'),
  ('gerente', 'shop_news alterar', 'ok:1'),
  ('gerente_outra', 'shop_news alterar', 'ok:0'),
  ('membro_owner', 'shop_news alterar', 'ok:1'),
  ('profissional', 'shop_news alterar', 'ok:0'),
  ('recepcao', 'shop_news alterar', 'ok:0'),
  ('sem_usuario', 'shop_news alterar', 'ok:0'),
  ('super_admin', 'shop_news alterar', 'ok:0'),
  ('super_recepcao', 'shop_news alterar', 'ok:0'),
  ('admin', 'shop_news incluir', 'ok:1'),
  ('cliente', 'shop_news incluir', 'erro:42501'),
  ('dona', 'shop_news incluir', 'ok:1'),
  ('dona_outra', 'shop_news incluir', 'erro:42501'),
  ('gerente', 'shop_news incluir', 'ok:1'),
  ('gerente_outra', 'shop_news incluir', 'erro:42501'),
  ('membro_owner', 'shop_news incluir', 'ok:1'),
  ('profissional', 'shop_news incluir', 'erro:42501'),
  ('recepcao', 'shop_news incluir', 'erro:42501'),
  ('sem_usuario', 'shop_news incluir', 'erro:42501'),
  ('super_admin', 'shop_news incluir', 'erro:42501'),
  ('super_recepcao', 'shop_news incluir', 'erro:42501'),
  ('admin', 'shop_news ler', 'ok:1'),
  ('cliente', 'shop_news ler', 'ok:1'),
  ('dona', 'shop_news ler', 'ok:1'),
  ('dona_outra', 'shop_news ler', 'ok:0'),
  ('gerente', 'shop_news ler', 'ok:1'),
  ('gerente_outra', 'shop_news ler', 'ok:0'),
  ('membro_owner', 'shop_news ler', 'ok:1'),
  ('profissional', 'shop_news ler', 'ok:0'),
  ('recepcao', 'shop_news ler', 'ok:0'),
  ('sem_usuario', 'shop_news ler', 'ok:0'),
  ('super_admin', 'shop_news ler', 'ok:0'),
  ('super_recepcao', 'shop_news ler', 'ok:0'),
  ('admin', 'shop_news mover para B', 'erro:42501'),
  ('cliente', 'shop_news mover para B', 'ok:0'),
  ('dona', 'shop_news mover para B', 'erro:42501'),
  ('dona_outra', 'shop_news mover para B', 'ok:0'),
  ('gerente', 'shop_news mover para B', 'erro:42501'),
  ('gerente_outra', 'shop_news mover para B', 'ok:0'),
  ('membro_owner', 'shop_news mover para B', 'erro:42501'),
  ('profissional', 'shop_news mover para B', 'ok:0'),
  ('recepcao', 'shop_news mover para B', 'ok:0'),
  ('sem_usuario', 'shop_news mover para B', 'ok:0'),
  ('super_admin', 'shop_news mover para B', 'ok:0'),
  ('super_recepcao', 'shop_news mover para B', 'ok:0'),
  ('admin', 'shop_reviews incluir', 'erro:42501'),
  ('cliente', 'shop_reviews incluir', 'erro:42501'),
  ('dona', 'shop_reviews incluir', 'erro:42501'),
  ('dona_outra', 'shop_reviews incluir', 'erro:42501'),
  ('gerente', 'shop_reviews incluir', 'erro:42501'),
  ('gerente_outra', 'shop_reviews incluir', 'erro:42501'),
  ('membro_owner', 'shop_reviews incluir', 'erro:42501'),
  ('profissional', 'shop_reviews incluir', 'erro:42501'),
  ('recepcao', 'shop_reviews incluir', 'erro:42501'),
  ('sem_usuario', 'shop_reviews incluir', 'erro:42501'),
  ('super_admin', 'shop_reviews incluir', 'erro:42501'),
  ('super_recepcao', 'shop_reviews incluir', 'erro:42501'),
  ('admin', 'shop_reviews ler', 'ok:1'),
  ('cliente', 'shop_reviews ler', 'ok:0'),
  ('dona', 'shop_reviews ler', 'ok:1'),
  ('dona_outra', 'shop_reviews ler', 'ok:0'),
  ('gerente', 'shop_reviews ler', 'ok:1'),
  ('gerente_outra', 'shop_reviews ler', 'ok:0'),
  ('membro_owner', 'shop_reviews ler', 'ok:1'),
  ('profissional', 'shop_reviews ler', 'ok:1'),
  ('recepcao', 'shop_reviews ler', 'ok:1'),
  ('sem_usuario', 'shop_reviews ler', 'ok:0'),
  ('super_admin', 'shop_reviews ler', 'ok:0'),
  ('super_recepcao', 'shop_reviews ler', 'ok:1'),
  ('admin', 'shop_reviews responder', 'ok:1'),
  ('cliente', 'shop_reviews responder', 'ok:0'),
  ('dona', 'shop_reviews responder', 'ok:1'),
  ('dona_outra', 'shop_reviews responder', 'ok:0'),
  ('gerente', 'shop_reviews responder', 'ok:1'),
  ('gerente_outra', 'shop_reviews responder', 'ok:0'),
  ('membro_owner', 'shop_reviews responder', 'ok:1'),
  ('profissional', 'shop_reviews responder', 'ok:0'),
  ('recepcao', 'shop_reviews responder', 'ok:0'),
  ('sem_usuario', 'shop_reviews responder', 'ok:0'),
  ('super_admin', 'shop_reviews responder', 'ok:0'),
  ('super_recepcao', 'shop_reviews responder', 'ok:0'),
  ('admin', 'subscription_plans alterar', 'ok:1'),
  ('cliente', 'subscription_plans alterar', 'ok:0'),
  ('dona', 'subscription_plans alterar', 'ok:1'),
  ('dona_outra', 'subscription_plans alterar', 'ok:0'),
  ('gerente', 'subscription_plans alterar', 'ok:1'),
  ('gerente_outra', 'subscription_plans alterar', 'ok:0'),
  ('membro_owner', 'subscription_plans alterar', 'ok:1'),
  ('profissional', 'subscription_plans alterar', 'ok:0'),
  ('recepcao', 'subscription_plans alterar', 'ok:0'),
  ('sem_usuario', 'subscription_plans alterar', 'ok:0'),
  ('super_admin', 'subscription_plans alterar', 'ok:0'),
  ('super_recepcao', 'subscription_plans alterar', 'ok:0'),
  ('admin', 'subscription_plans incluir', 'ok:1'),
  ('cliente', 'subscription_plans incluir', 'erro:42501'),
  ('dona', 'subscription_plans incluir', 'ok:1'),
  ('dona_outra', 'subscription_plans incluir', 'erro:42501'),
  ('gerente', 'subscription_plans incluir', 'ok:1'),
  ('gerente_outra', 'subscription_plans incluir', 'erro:42501'),
  ('membro_owner', 'subscription_plans incluir', 'ok:1'),
  ('profissional', 'subscription_plans incluir', 'erro:42501'),
  ('recepcao', 'subscription_plans incluir', 'erro:42501'),
  ('sem_usuario', 'subscription_plans incluir', 'erro:42501'),
  ('super_admin', 'subscription_plans incluir', 'erro:42501'),
  ('super_recepcao', 'subscription_plans incluir', 'erro:42501'),
  ('admin', 'subscription_plans ler', 'ok:1'),
  ('cliente', 'subscription_plans ler', 'ok:1'),
  ('dona', 'subscription_plans ler', 'ok:1'),
  ('dona_outra', 'subscription_plans ler', 'ok:0'),
  ('gerente', 'subscription_plans ler', 'ok:1'),
  ('gerente_outra', 'subscription_plans ler', 'ok:0'),
  ('membro_owner', 'subscription_plans ler', 'ok:1'),
  ('profissional', 'subscription_plans ler', 'ok:0'),
  ('recepcao', 'subscription_plans ler', 'ok:0'),
  ('sem_usuario', 'subscription_plans ler', 'ok:0'),
  ('super_admin', 'subscription_plans ler', 'ok:0'),
  ('super_recepcao', 'subscription_plans ler', 'ok:0'),
  ('admin', 'subscriptions alterar', 'erro:42501'),
  ('cliente', 'subscriptions alterar', 'erro:42501'),
  ('dona', 'subscriptions alterar', 'erro:42501'),
  ('dona_outra', 'subscriptions alterar', 'erro:42501'),
  ('gerente', 'subscriptions alterar', 'erro:42501'),
  ('gerente_outra', 'subscriptions alterar', 'erro:42501'),
  ('membro_owner', 'subscriptions alterar', 'erro:42501'),
  ('profissional', 'subscriptions alterar', 'erro:42501'),
  ('recepcao', 'subscriptions alterar', 'erro:42501'),
  ('sem_usuario', 'subscriptions alterar', 'erro:42501'),
  ('super_admin', 'subscriptions alterar', 'erro:42501'),
  ('super_recepcao', 'subscriptions alterar', 'erro:42501'),
  ('admin', 'subscriptions incluir', 'erro:42501'),
  ('cliente', 'subscriptions incluir', 'erro:42501'),
  ('dona', 'subscriptions incluir', 'erro:42501'),
  ('dona_outra', 'subscriptions incluir', 'erro:42501'),
  ('gerente', 'subscriptions incluir', 'erro:42501'),
  ('gerente_outra', 'subscriptions incluir', 'erro:42501'),
  ('membro_owner', 'subscriptions incluir', 'erro:42501'),
  ('profissional', 'subscriptions incluir', 'erro:42501'),
  ('recepcao', 'subscriptions incluir', 'erro:42501'),
  ('sem_usuario', 'subscriptions incluir', 'erro:42501'),
  ('super_admin', 'subscriptions incluir', 'erro:42501'),
  ('super_recepcao', 'subscriptions incluir', 'erro:42501'),
  ('admin', 'subscriptions ler', 'ok:1'),
  ('cliente', 'subscriptions ler', 'ok:1'),
  ('dona', 'subscriptions ler', 'ok:1'),
  ('dona_outra', 'subscriptions ler', 'ok:0'),
  ('gerente', 'subscriptions ler', 'ok:1'),
  ('gerente_outra', 'subscriptions ler', 'ok:0'),
  ('membro_owner', 'subscriptions ler', 'ok:1'),
  ('profissional', 'subscriptions ler', 'ok:0'),
  ('recepcao', 'subscriptions ler', 'ok:0'),
  ('sem_usuario', 'subscriptions ler', 'ok:0'),
  ('super_admin', 'subscriptions ler', 'ok:0'),
  ('super_recepcao', 'subscriptions ler', 'ok:0'),
  ('admin', 'suppliers alterar', 'ok:1'),
  ('cliente', 'suppliers alterar', 'ok:0'),
  ('dona', 'suppliers alterar', 'ok:1'),
  ('dona_outra', 'suppliers alterar', 'ok:0'),
  ('gerente', 'suppliers alterar', 'ok:1'),
  ('gerente_outra', 'suppliers alterar', 'ok:0'),
  ('membro_owner', 'suppliers alterar', 'ok:1'),
  ('profissional', 'suppliers alterar', 'ok:0'),
  ('recepcao', 'suppliers alterar', 'ok:0'),
  ('sem_usuario', 'suppliers alterar', 'ok:0'),
  ('super_admin', 'suppliers alterar', 'ok:0'),
  ('super_recepcao', 'suppliers alterar', 'ok:0'),
  ('admin', 'suppliers incluir', 'ok:1'),
  ('cliente', 'suppliers incluir', 'erro:42501'),
  ('dona', 'suppliers incluir', 'ok:1'),
  ('dona_outra', 'suppliers incluir', 'erro:42501'),
  ('gerente', 'suppliers incluir', 'ok:1'),
  ('gerente_outra', 'suppliers incluir', 'erro:42501'),
  ('membro_owner', 'suppliers incluir', 'ok:1'),
  ('profissional', 'suppliers incluir', 'erro:42501'),
  ('recepcao', 'suppliers incluir', 'erro:42501'),
  ('sem_usuario', 'suppliers incluir', 'erro:42501'),
  ('super_admin', 'suppliers incluir', 'erro:42501'),
  ('super_recepcao', 'suppliers incluir', 'erro:42501'),
  ('admin', 'suppliers ler', 'ok:1'),
  ('cliente', 'suppliers ler', 'ok:0'),
  ('dona', 'suppliers ler', 'ok:1'),
  ('dona_outra', 'suppliers ler', 'ok:0'),
  ('gerente', 'suppliers ler', 'ok:1'),
  ('gerente_outra', 'suppliers ler', 'ok:0'),
  ('membro_owner', 'suppliers ler', 'ok:1'),
  ('profissional', 'suppliers ler', 'ok:0'),
  ('recepcao', 'suppliers ler', 'ok:0'),
  ('sem_usuario', 'suppliers ler', 'ok:0'),
  ('super_admin', 'suppliers ler', 'ok:0'),
  ('super_recepcao', 'suppliers ler', 'ok:0'),
  ('catalogo', 'authenticated sem EXECUTE beauty_onboarding_readiness', 'true'),
  ('catalogo', 'authenticated sem EXECUTE complete_beauty_onboarding', 'true'),
  ('catalogo', 'authenticated sem EXECUTE dz23_beauty_record_eye_service', 'true'),
  ('catalogo', 'authenticated sem EXECUTE dz23_beauty_record_nail_extension', 'true'),
  ('catalogo', 'authenticated sem EXECUTE dz23_beauty_record_nail_service', 'true'),
  ('catalogo', 'authenticated sem EXECUTE dz23_beauty_record_procedure', 'true'),
  ('catalogo', 'authenticated sem EXECUTE dz23_queue_whatsapp_message', 'true'),
  ('catalogo', 'authenticated sem EXECUTE dz23_reconcile_whatsapp_campaign_delivery', 'true'),
  ('catalogo', 'authenticated sem EXECUTE dz23_record_cash_entry', 'true'),
  ('catalogo', 'authenticated sem EXECUTE dz23_replace_professional_schedule', 'true'),
  ('catalogo', 'authenticated sem EXECUTE dz23_save_beauty_professional_profile', 'true'),
  ('catalogo', 'authenticated sem EXECUTE dz23_set_client_archived', 'true'),
  ('catalogo', 'authenticated sem EXECUTE dz23_set_club_subscription_status', 'true'),
  ('catalogo', 'authenticated sem EXECUTE dz23_start_club_subscription', 'true'),
  ('catalogo', 'authenticated sem EXECUTE dz23_whatsapp_conversation_action', 'true'),
  ('catalogo', 'authenticated sem EXECUTE check_slot_conflict', 'true'),
  ('catalogo', 'authenticated sem EXECUTE request_refund', 'true'),
  ('catalogo', 'authenticated sem EXECUTE create_shop_with_owner', 'true');

DO $confere$
DECLARE
  difs text;
  total int;
BEGIN
  SELECT count(*) INTO total FROM resultado;
  IF total <> 616 THEN
    RAISE EXCEPTION 'FALHOU: a prova rodou % células, esperadas 616', total;
  END IF;
  SELECT string_agg(format('%s / %s: obtido %s, esperado %s',
                          coalesce(r.papel, e.papel), coalesce(r.nome, e.nome),
                          coalesce(r.valor, '(nada)'), coalesce(e.valor, '(nada)')),
                   E'\n' ORDER BY coalesce(r.nome, e.nome), coalesce(r.papel, e.papel))
    INTO difs
    FROM resultado r
    FULL JOIN esperado e ON e.papel = r.papel AND e.nome = r.nome
   WHERE r.valor IS DISTINCT FROM e.valor;
  IF difs IS NOT NULL THEN
    RAISE EXCEPTION E'FALHOU: matriz de acesso diferente do esperado:\n%', difs;
  END IF;
  RAISE NOTICE 'OK: % células conferidas (gerencia sem super_admin)', total;
END $confere$;

ROLLBACK;
