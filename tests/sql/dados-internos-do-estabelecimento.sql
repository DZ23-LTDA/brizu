-- Item 1.314 (20261124003595): o dado interno do estabelecimento não sai pela API, e as telas seguem lendo o que mostram.
--   1. ATAQUE: ninguém lê, filtra nem converte em JSON as 17 colunas fechadas, nem o suporte;
--   2. a equipe lê as colunas abertas do próprio estabelecimento; quem é de fora não lê a linha;
--   3. quem precisa do dado fechado segue recebendo pela função: dona principal o fiscal, dona suspensa o aviso;
--   4. a dona principal segue gravando CNPJ e razão social; o servidor lê tudo;
--   5. TRAVA: coluna nova sem decisão escrita reprova, e também rotina, visão ou regra que leia coluna fechada com o papel da pessoa;
--   6. contraprova: com a leitura de antes, a recepção lê o CNPJ.
-- Pela API de verdade: sessão authenticator com o papel e o JWT de cada pessoa (por isso roda como supabase_admin).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_o text, _veio text, _quer text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _quer THEN RAISE EXCEPTION 'FALHOU: %: esperado "%", veio "%"', _o, _quer, _veio; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('socia'), ('admin'), ('gerente'), ('recepcao'), ('profissional'), ('cliente'), ('estranho'),
  ('dona_de_outro'), ('dona_suspensa'), ('equipe'), ('equipe_s'), ('suporte_s'), ('loja'), ('outra_loja'), ('suspensa');
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE plpgsql STABLE AS $f$
DECLARE v uuid;
BEGIN
  SELECT id INTO STRICT v FROM ids WHERE nome = _n;
  RETURN v;
END $f$;
-- cada chamada é um pedido novo: sem a marca que o gancho do suporte deixa no pedido
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', CASE
      WHEN _quem IN ('anon', 'service_role') THEN json_build_object('role', _quem)
      WHEN _quem = 'suporte' THEN json_build_object('role', 'authenticated', 'sub', pg_temp.id('dona'), 'session_id', pg_temp.id('suporte_s'))
      ELSE json_build_object('role', 'authenticated', 'sub', pg_temp.id(_quem)) END::text, true),
    set_config('brizu.sem_suporte', '', true);
  EXECUTE format('SET LOCAL ROLE %I', CASE WHEN _quem IN ('anon', 'service_role') THEN _quem ELSE 'authenticated' END);
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN v := 'SEM PERMISSÃO';
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN coalesce(v, 'NADA');
END $f$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at, created_at)
SELECT id, 'dados-' || id || '@teste.invalid', now(), now() FROM ids
 WHERE nome NOT IN ('loja', 'outra_loja', 'suspensa', 'equipe_s', 'suporte_s');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (pg_temp.id('equipe_s'), pg_temp.id('equipe'), now(), now(), 'aal2');
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('equipe'), 'super_admin');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, trial_ends_at, cnpj, legal_name, email)
SELECT ARRAY['barbearia'], pg_temp.id(l), pg_temp.id(d), 'Prova dados', 'prova-dados-' || pg_temp.id(l), now() + interval '10 days',
       '11222333000181', 'SEGREDO razão', 'segredo@teste.invalid'
  FROM (VALUES ('loja', 'dona'), ('outra_loja', 'dona_de_outro'), ('suspensa', 'dona_suspensa')) AS x(l, d);
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT pg_temp.id(l), pg_temp.id(p), r::public.member_role
  FROM (VALUES ('loja', 'dona', 'owner'), ('loja', 'socia', 'owner'), ('loja', 'admin', 'admin'), ('loja', 'gerente', 'manager'),
               ('loja', 'recepcao', 'reception'), ('loja', 'profissional', 'professional'),
               ('outra_loja', 'dona_de_outro', 'owner'), ('suspensa', 'dona_suspensa', 'owner')) AS x(l, p, r);
INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (pg_temp.id('loja'), 'Cliente', '+5511900003595', pg_temp.id('cliente'));
SET LOCAL session_replication_role = origin;
-- a plataforma suspende e oculta pela função dela
SELECT public.brizu_tirar_do_ar(pg_temp.id('suspensa'), m, 'em análise') IS NOT NULL AS fora FROM unnest(ARRAY['suspensao', 'ocultacao']) AS m;

-- o suporte entra na conta da dona, no estabelecimento dela
ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.brizu_barrar_sessao_revogada';
CREATE TEMP TABLE aberta ON COMMIT DROP AS
  SELECT (public.brizu_suporte_preparar(pg_temp.id('equipe'), pg_temp.id('equipe_s'), pg_temp.id('dona'), pg_temp.id('loja'),
                                        'prova') ->> 'id')::uuid AS id;
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (pg_temp.id('suporte_s'), pg_temp.id('dona'), now(), now(), 'aal1');
SELECT public.brizu_suporte_ligar(id, pg_temp.id('suporte_s')) IS NOT NULL AS ligado FROM aberta;

-- A DECISÃO de cada coluna de shops. Coluna nova: se uma tela a lê pela sessão, a migração dela dá GRANT SELECT (coluna) e o nome
-- entra em "abertas"; se não lê, entra em "fechadas". Dado fiscal, de cobrança, de prova de posse ou de controle é "fechadas".
CREATE TEMP TABLE abertas ON COMMIT DROP AS SELECT unnest(ARRAY[
  -- 003475: se a recepção vende pacote; regra de trabalho da própria equipe
  'recepcao_vende_pacote',
  'id', 'owner_id', 'name', 'slug', 'phone', 'plan', 'plan_status', 'logo_url', 'primary_color', 'address', 'created_at',
  'updated_at', 'cover_url', 'city', 'state', 'zip', 'instagram_url', 'facebook_url', 'tiktok_url', 'website_url',
  'business_hours', 'branding', 'public_domain', 'onboarding_completed_at', 'automations', 'latitude', 'longitude',
  'whatsapp_instance_name', 'whatsapp_status', 'ai_auto_reply_enabled', 'ai_paused_until', 'ai_resume_minutes', 'business_type',
  'ai_voice_enabled', 'ai_voice_id', 'ai_voice_provider', 'ai_voice_mode', 'ai_voice_profile', 'trial_ends_at', 'plan_cycle',
  'marketplace_visible', 'marketplace_premium', 'marketplace_premium_until', 'amenities', 'cashback_pct', 'payment_methods',
  'has_real_photos', 'photo_status', 'primary_image_type', 'whatsapp', 'description', 'neighborhood', 'rating',
  'plan_expires_at', 'ai_plan', 'ai_monthly_limit', 'active_whatsapp_provider', 'timezone', 'bookings_enabled', 'seo_indexable',
  'ramos', 'codigo_ibge', 'booking_start_with_professional', 'cidade_busca', 'comissao_em_pacote', 'fuso_escolhido',
  'fuso_confirmado_em', 'ramos_a_confirmar', 'profissional_pausa', 'profissional_folga', 'profissional_atende_sem_hora',
  'profissional_atraso']) AS coluna;
CREATE TEMP TABLE fechadas ON COMMIT DROP AS SELECT unnest(ARRAY[
  'cnpj', 'legal_name', 'email', 'mp_preapproval_id', 'plan_origem', 'plan_estado_versao', 'excesso_avisado_em', 'suspensa_em',
  'oculta_em', 'needs_owner_review', 'import_id', 'source', 'source_platform', 'source_url', 'claim_status', 'claimed_at',
  'whatsapp_instance']) AS coluna;
GRANT SELECT ON abertas, fechadas TO PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;

SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE
  q text;
  c text;
  ataque text;
  v_pessoas constant text[] := ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranho', 'dona_de_outro', 'suporte'];
  v_equipe constant text[] := ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'suporte'];
  v_loja constant uuid := pg_temp.id('loja');
BEGIN
  PERFORM pg_temp.confere('a sessão é mesmo de suporte', pg_temp.como('suporte', 'SELECT public.brizu_estado_da_sessao()'), 'suporte');
  FOREACH q IN ARRAY v_pessoas LOOP
    -- 1) as fechadas, por todos os caminhos
    FOR c IN SELECT coluna FROM fechadas LOOP
      FOREACH ataque IN ARRAY ARRAY['SELECT %1$I::text FROM public.shops', 'SELECT count(*) FROM public.shops WHERE %1$I IS NOT NULL',
                                    'SELECT name FROM public.shops ORDER BY %1$I', 'SELECT to_jsonb(x) ->> %1$L FROM public.shops x'] LOOP
        PERFORM pg_temp.confere('ATAQUE: ' || q || ', ' || c, pg_temp.como(q, format(ataque, c)), 'SEM PERMISSÃO');
      END LOOP;
    END LOOP;
    -- 2) as abertas, todas de uma vez, como a leitura do painel
    PERFORM pg_temp.confere(q || ' lê o estabelecimento', pg_temp.como(q, format('SELECT x.name FROM (SELECT %s FROM public.shops WHERE id = %L) x',
      (SELECT string_agg(format('%I', coluna), ', ') FROM abertas), v_loja)), CASE WHEN q = ANY (v_equipe) THEN 'Prova dados' ELSE 'NADA' END);
  END LOOP;
  PERFORM pg_temp.confere('sem entrar', pg_temp.como('anon', 'SELECT count(id) FROM public.shops'), 'SEM PERMISSÃO');

  -- 3) o dado fechado segue saindo pela função, para quem pode
  PERFORM pg_temp.confere('a dona principal lê o dado fiscal', pg_temp.como('dona', format('SELECT cnpj || '' '' || legal_name FROM public.get_shop_sensitive_settings(%L)', v_loja)),
    '11222333000181 SEGREDO razão');
  PERFORM pg_temp.confere('a recepção não', pg_temp.como('recepcao', format('SELECT cnpj FROM public.get_shop_sensitive_settings(%L)', v_loja)), 'SEM PERMISSÃO');

  FOREACH q IN ARRAY ARRAY['suspensa_em', 'oculta_em'] LOOP
    PERFORM pg_temp.confere('a dona suspensa não lê ' || q, pg_temp.como('dona_suspensa', format('SELECT %I::text FROM public.shops', q)), 'SEM PERMISSÃO');
  END LOOP;
  PERFORM pg_temp.confere('mas recebe o aviso e o motivo', pg_temp.como('dona_suspensa',
    format('SELECT concat_ws('' '', suspensa, oculta, motivo_da_suspensao, motivo_da_ocultacao) FROM public.brizu_fora_do_ar(%L)', pg_temp.id('suspensa'))), 't t em análise em análise');

  -- 4) gravar sem ler, como a tela de Configurações; e o servidor
  PERFORM pg_temp.confere('a dona grava o dado fiscal', pg_temp.como('dona', format('WITH g AS (UPDATE public.shops SET cnpj = ''11444777000161'', legal_name = ''Nova'' WHERE id = %L RETURNING id) SELECT count(*) FROM g', v_loja)), '1');
  PERFORM pg_temp.confere('o servidor lê', pg_temp.como('service_role', format('SELECT cnpj || '' '' || legal_name || '' '' || email FROM public.shops WHERE id = %L', v_loja)),
    '11444777000161 Nova segredo@teste.invalid');
END $$;
RESET SESSION AUTHORIZATION;

-- 5) a trava
CREATE FUNCTION pg_temp.sem_decisao() RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(a.attname || CASE
           WHEN a.attname IN (SELECT coluna FROM fechadas) THEN ' (fechada, mas a API lê)'
           WHEN a.attname IN (SELECT coluna FROM abertas) THEN ' (aberta, mas a API não lê: falta GRANT SELECT na migração)'
           ELSE ' (nova: decida em abertas ou fechadas, neste arquivo)' END, ', ' ORDER BY a.attnum)
    FROM pg_attribute a
   WHERE a.attrelid = 'public.shops'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND NOT (a.attname IN (SELECT coluna FROM abertas) AND has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT'))
     AND NOT (a.attname IN (SELECT coluna FROM fechadas) AND NOT has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT'))
$f$;
SELECT pg_temp.confere('coluna de shops sem decisão de leitura pela API', pg_temp.sem_decisao(), NULL);
ALTER TABLE public.shops ADD COLUMN prova_coluna_nova text;
SELECT pg_temp.confere('a trava enxerga a coluna nova', pg_temp.sem_decisao(), 'prova_coluna_nova (nova: decida em abertas ou fechadas, neste arquivo)');
GRANT SELECT (prova_coluna_nova) ON public.shops TO authenticated;
SELECT pg_temp.confere('e só o GRANT não basta', pg_temp.sem_decisao(), 'prova_coluna_nova (nova: decida em abertas ou fechadas, neste arquivo)');
-- rotina que roda com o papel da pessoa e lê coluna fechada, ou a linha inteira, quebraria em produção
CREATE FUNCTION pg_temp.rotinas_que_quebram() RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(p.oid::regprocedure::text, ', ')
    FROM pg_proc p
   WHERE NOT p.prosecdef AND p.pronamespace <> pg_my_temp_schema() AND p.prosrc ~ '\mpublic\.shops\M'
     AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'))
     AND (p.prosrc ~ ('\m(' || (SELECT string_agg(coluna, '|') FROM fechadas) || ')\M')
          OR p.prosrc ~* '(shops%rowtype|(from|join)\s+public\.shops\s+(as\s+)?(\w+)\M.*\m(to_jsonb|row_to_json)\(\s*\4\s*\)|\mselect\s+\*\s+(into\s+\w+\s+)?from\s+public\.shops\M)')
$f$;
SELECT pg_temp.confere('rotina da pessoa que lê coluna fechada de shops', pg_temp.rotinas_que_quebram(), NULL);
CREATE FUNCTION public.prova_rotina_da_pessoa() RETURNS text LANGUAGE sql AS 'SELECT cnpj FROM public.shops LIMIT 1';
SELECT pg_temp.confere('a trava enxerga a rotina', pg_temp.rotinas_que_quebram(), 'prova_rotina_da_pessoa()');
CREATE OR REPLACE FUNCTION public.prova_rotina_da_pessoa() RETURNS text LANGUAGE sql AS 'SELECT x.id::text FROM public.shops x WHERE to_jsonb(x) IS NOT NULL';
SELECT pg_temp.confere('e a que lê a linha inteira', pg_temp.rotinas_que_quebram(), 'prova_rotina_da_pessoa()');
-- regra de acesso (qualquer tabela) e visão com o papel de quem consulta
SELECT pg_temp.confere('regra ou visão da pessoa que lê coluna fechada de shops', (
  SELECT string_agg(DISTINCT coalesce(pol.polrelid::regclass::text || ': ' || pol.polname, r.ev_class::regclass::text), ', ')
    FROM pg_depend d
    JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid AND a.attname IN (SELECT coluna FROM fechadas)
    LEFT JOIN pg_policy pol ON d.classid = 'pg_policy'::regclass AND pol.oid = d.objid
    LEFT JOIN pg_rewrite r ON d.classid = 'pg_rewrite'::regclass AND r.oid = d.objid
    LEFT JOIN pg_class v ON v.oid = r.ev_class
   WHERE d.refobjid = 'public.shops'::regclass
     AND (pol.oid IS NOT NULL OR (v.reloptions::text ~ 'security_invoker=(true|on)' AND has_any_column_privilege('authenticated', v.oid, 'SELECT')))), NULL);
SELECT pg_temp.confere('shops no realtime', (SELECT string_agg(pubname, ', ') FROM pg_publication_tables WHERE schemaname = 'public' AND tablename = 'shops'), NULL);

-- 6) contraprova: a leitura de antes entrega o CNPJ à recepção
GRANT SELECT ON public.shops TO authenticated;
SET LOCAL SESSION AUTHORIZATION authenticator;
SELECT pg_temp.confere('a contraprova enxerga', pg_temp.como('recepcao', 'SELECT cnpj FROM public.shops'), '11444777000161');
RESET SESSION AUTHORIZATION;

SELECT 'o dado interno do estabelecimento não sai pela API: OK' AS resultado;
ROLLBACK;
