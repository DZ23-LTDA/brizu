-- As respostas das três perguntas do cadastro (20261124003770). Como a API vê: session_user = authenticator. Prova:
--   1  só a dona principal grava e dispensa; sócia, gerência, dona de outro, plataforma, sem sessão, anônimo e
--      servidor são recusados;
--   2  só os códigos das três listas entram, nada de texto livre, e pelo menos uma resposta;
--   3  as outras chaves de integrations_state ficam como estavam; repetir não muda nada; a segunda resposta soma;
--   4  "dispensar" só marca quem respondeu, e vale para sempre;
--   5  a sessão de suporte aberta na conta da dona é recusada.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('socia'), ('gerente'), ('dona2'), ('super'), ('super_s'), ('dona_s'), ('suporte_s'),
  ('loja'), ('sem_resposta');
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql AS $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN RAISE EXCEPTION '%: esperava %, veio %', _o_que, _esperado, _veio; END IF;
END $f$;
CREATE FUNCTION pg_temp.como(_quem text, _sql text, _papel text DEFAULT 'authenticated', _sessao text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('role', _papel,
    'sub', CASE WHEN _quem IS NULL THEN NULL ELSE pg_temp.id(_quem) END,
    'session_id', CASE WHEN _sessao IS NULL THEN NULL ELSE pg_temp.id(_sessao) END))::text, true);
  SET SESSION AUTHORIZATION authenticator;
  PERFORM set_config('role', _papel, true);
  BEGIN
    EXECUTE _sql INTO v;
    v := 'ok';
  EXCEPTION WHEN OTHERS THEN
    v := SQLSTATE;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.responde(_quem text, _agenda text, _problema text, _pessoas text, _loja text DEFAULT 'loja')
RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_responder_cadastro(%L, %L, %L, %L)',
    pg_temp.id(_loja), _agenda, _problema, _pessoas)) $f$;
CREATE FUNCTION pg_temp.estado(_loja text DEFAULT 'loja') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT s.integrations_state FROM public.shop_onboarding_state s WHERE s.shop_id = pg_temp.id(_loja) $f$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at)
SELECT i.id, 'prova-3770-' || i.nome || '@teste.invalid', now() FROM ids i WHERE i.nome IN ('dona', 'socia', 'gerente', 'dona2', 'super');
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('super'), 'super_admin');
INSERT INTO public.shops (id, ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
SELECT pg_temp.id(l.loja), ARRAY['barbearia'], pg_temp.id(l.dona), 'Prova ' || l.loja,
       'prova-3770-' || replace(l.loja, '_', '-') || '-' || left(pg_temp.id(l.loja)::text, 8), 'active', now() + interval '7 days', 'America/Sao_Paulo'
  FROM (VALUES ('loja', 'dona'), ('sem_resposta', 'dona')) AS l(loja, dona);
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT pg_temp.id('loja'), pg_temp.id(m.quem), m.papel::public.member_role
  FROM (VALUES ('dona', 'owner'), ('socia', 'owner'), ('gerente', 'manager')) AS m(quem, papel);
INSERT INTO public.shop_onboarding_state (shop_id, integrations_state)
VALUES (pg_temp.id('loja'), '{"whatsapp": "depois", "google": {"ligado": false}}');
SET LOCAL session_replication_role = origin;

-- 1) papéis
DO $$
DECLARE v_quem text; v_papel text;
BEGIN
  FOREACH v_quem IN ARRAY ARRAY['socia', 'gerente', 'dona2', 'super', NULL] LOOP
    PERFORM pg_temp.igual('1) responder: ' || coalesce(v_quem, 'sem sessão'), pg_temp.responde(v_quem, 'caderno', NULL, NULL), '42501');
    PERFORM pg_temp.igual('1) dispensar: ' || coalesce(v_quem, 'sem sessão'),
      pg_temp.como(v_quem, format('SELECT public.brizu_dispensar_comece_por_aqui(%L)', pg_temp.id('loja'))), '42501');
  END LOOP;
  FOREACH v_papel IN ARRAY ARRAY['anon', 'service_role'] LOOP
    PERFORM pg_temp.igual('1) ' || v_papel,
      pg_temp.como(NULL, format('SELECT public.brizu_responder_cadastro(%L, ''caderno'', NULL, NULL)', pg_temp.id('loja')), v_papel), '42501');
  END LOOP;
  PERFORM pg_temp.igual('1) estado intacto', pg_temp.estado()::text, '{"google": {"ligado": false}, "whatsapp": "depois"}');
END $$;

-- 2) listas fechadas
DO $$
BEGIN
  PERFORM pg_temp.igual('2) agenda livre', pg_temp.responde('dona', 'no papel de pão', NULL, NULL), '22023');
  PERFORM pg_temp.igual('2) problema livre', pg_temp.responde('dona', 'caderno', 'outro', NULL), '22023');
  PERFORM pg_temp.igual('2) pessoas livre', pg_temp.responde('dona', NULL, NULL, '3'), '22023');
  PERFORM pg_temp.igual('2) vazio', pg_temp.responde('dona', NULL, NULL, NULL), '22023');
END $$;

-- 3) preserva, idempotente e soma
DO $$
DECLARE v_antes timestamptz;
BEGIN
  PERFORM pg_temp.igual('3) grava', pg_temp.responde('dona', 'outro_sistema', 'faltas', NULL), 'ok');
  PERFORM pg_temp.igual('3) outras chaves', (pg_temp.estado() - 'primeiras_respostas')::text, '{"google": {"ligado": false}, "whatsapp": "depois"}');
  PERFORM pg_temp.igual('3) respostas', (pg_temp.estado() -> 'primeiras_respostas')::text, '{"agenda": "outro_sistema", "problema": "faltas"}');
  UPDATE public.shop_onboarding_state SET updated_at = now() - interval '1 day' WHERE shop_id = pg_temp.id('loja');
  SELECT updated_at INTO v_antes FROM public.shop_onboarding_state WHERE shop_id = pg_temp.id('loja');
  PERFORM pg_temp.igual('3) repetir', pg_temp.responde('dona', 'outro_sistema', 'faltas', NULL), 'ok');
  PERFORM pg_temp.igual('3) repetir não regrava',
    (SELECT (updated_at = v_antes)::text FROM public.shop_onboarding_state WHERE shop_id = pg_temp.id('loja')), 'true');
  PERFORM pg_temp.igual('3) soma', pg_temp.responde('dona', NULL, NULL, 'so_eu'), 'ok');
  PERFORM pg_temp.igual('3) somado', (pg_temp.estado() -> 'primeiras_respostas')::text,
    '{"agenda": "outro_sistema", "pessoas": "so_eu", "problema": "faltas"}');
END $$;

-- 4) dispensar
DO $$
BEGIN
  PERFORM pg_temp.igual('4) dispensa',
    pg_temp.como('dona', format('SELECT public.brizu_dispensar_comece_por_aqui(%L)', pg_temp.id('loja'))), 'ok');
  PERFORM pg_temp.igual('4) marcado', pg_temp.estado() #>> '{primeiras_respostas,dispensado}', 'true');
  PERFORM pg_temp.igual('4) responder de novo não volta o bloco', pg_temp.responde('dona', 'caderno', NULL, NULL), 'ok');
  PERFORM pg_temp.igual('4) continua dispensado', pg_temp.estado() #>> '{primeiras_respostas,dispensado}', 'true');
  PERFORM pg_temp.igual('4) sem resposta',
    pg_temp.como('dona', format('SELECT public.brizu_dispensar_comece_por_aqui(%L)', pg_temp.id('sem_resposta'))), 'ok');
  PERFORM pg_temp.igual('4) sem resposta não cria linha', pg_temp.estado('sem_resposta')::text, NULL);
END $$;

-- 5) suporte
SET LOCAL session_replication_role = replica;
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES
  (pg_temp.id('super_s'), pg_temp.id('super'), now(), now(), 'aal2'), (pg_temp.id('dona_s'), pg_temp.id('dona'), now(), now(), 'aal1'),
  (pg_temp.id('suporte_s'), pg_temp.id('dona'), now(), now(), 'aal1');
SET LOCAL session_replication_role = origin;
CREATE TEMP TABLE aberta ON COMMIT DROP AS
SELECT (public.brizu_suporte_preparar(pg_temp.id('super'), pg_temp.id('super_s'), pg_temp.id('dona'), pg_temp.id('loja'), 'prova') ->> 'id')::uuid AS id;
SELECT public.brizu_suporte_ligar(id, pg_temp.id('suporte_s')) FROM aberta;
DO $$
BEGIN
  PERFORM pg_temp.igual('5) responder no suporte', pg_temp.como('dona',
    format('SELECT public.brizu_responder_cadastro(%L, ''whatsapp'', NULL, NULL)', pg_temp.id('loja')), 'authenticated', 'suporte_s'), '42501');
  PERFORM pg_temp.igual('5) dispensar no suporte', pg_temp.como('dona',
    format('SELECT public.brizu_dispensar_comece_por_aqui(%L)', pg_temp.id('loja')), 'authenticated', 'suporte_s'), '42501');
  -- a sessão normal da própria dona continua valendo com o suporte aberto em outra
  PERFORM pg_temp.igual('5) sessão da dona', pg_temp.como('dona',
    format('SELECT public.brizu_responder_cadastro(%L, ''whatsapp'', NULL, NULL)', pg_temp.id('loja')), 'authenticated', 'dona_s'), 'ok');
END $$;

SELECT 'ok: primeiras respostas';
ROLLBACK;
