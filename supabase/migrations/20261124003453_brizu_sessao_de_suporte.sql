-- A entrada do suporte na conta de outra pessoa deixa de ser uma sessão comum dela (item 1.165).
--
-- Era: platformImpersonate e platformImpersonateShopOwner entregavam à tela um link mágico da conta. Quem
-- abrisse o link virava a pessoa, sem prazo, sem marca e com tudo o que ela pode: exportar clientes, devolver
-- dinheiro, trocar a senha, excluir a conta.
--
-- É: a sessão aberta pelo suporte fica registrada (quem, em quem, em qual estabelecimento, por quê, até quando)
-- e o banco a reconhece pelo session_id do token. Nela:
--   * só o estabelecimento escolhido aparece;
--   * só passam as portas da lista (private.brizu_suporte_portas); a porta e a tabela novas nascem RECUSADAS;
--   * dado de saúde, conversas, chaves de integração, tabelas pessoais e arquivos guardados não aparecem;
--   * a sessão acaba no prazo, quando a pessoa ou a dona encerra, e quando quem abriu sai, é bloqueado ou perde
--     o papel;
--   * enquanto ela está aberta, senha, e-mail, telefone, segundo fator e exclusão da conta ficam parados.
--
-- A entrada NÃO abre (brizu_suporte_preparar recusa) se faltar uma das travas: o gancho do PostgREST, o gatilho
-- em auth.users e o gatilho em auth.mfa_factors.
--
-- Motivo de recusa de credencial de OUTRA frente: entra na âncora [encaixe:motivo] de
-- private.brizu_recusa_credencial, trocada por ", private.sua_funcao(_usuario, _mudanca) /* [encaixe:motivo] */".

BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1) O registro
CREATE TABLE private.brizu_sessoes_de_suporte (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- a conta em que o suporte entrou
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  -- vazio só para quem não é da equipe de nenhum estabelecimento
  shop_id uuid REFERENCES public.shops (id) ON DELETE CASCADE,
  -- quem é da plataforma e abriu, e a sessão dele
  ator uuid NOT NULL,
  ator_sessao uuid NOT NULL,
  motivo text NOT NULL CHECK (char_length(motivo) BETWEEN 3 AND 500),
  -- vazio enquanto o servidor ainda não obteve a sessão
  session_id uuid UNIQUE,
  criada_em timestamptz NOT NULL DEFAULT now(),
  vale_ate timestamptz NOT NULL,
  encerrada_em timestamptz,
  encerrada_por uuid,
  -- o último acesso da própria pessoa: abrir a sessão muda o do Auth
  ultimo_acesso_antes timestamptz
);
COMMENT ON TABLE private.brizu_sessoes_de_suporte IS
  'Cada entrada do suporte na conta de outra pessoa. O token da sessão é reconhecido por session_id.';
-- uma entrada por vez em cada conta
CREATE UNIQUE INDEX brizu_sessoes_de_suporte_uma_por_conta
  ON private.brizu_sessoes_de_suporte (user_id) WHERE encerrada_em IS NULL;
CREATE INDEX brizu_sessoes_de_suporte_loja ON private.brizu_sessoes_de_suporte (shop_id, criada_em DESC);
ALTER TABLE private.brizu_sessoes_de_suporte ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_sessoes_de_suporte FROM PUBLIC, anon, authenticated, service_role;

-- 2) O token de agora é de suporte?
CREATE FUNCTION private.brizu_sessao_de_agora()
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $fn$
  SELECT CASE
    WHEN c.claims ->> 'role' IN ('anon', 'service_role') THEN NULL
    WHEN c.claims ->> 'session_id' ~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
      THEN (c.claims ->> 'session_id')::uuid
  END
  FROM (SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb AS claims) c;
$fn$;

-- vale também para a sessão já encerrada: ela segue sendo de suporte até o token vencer
CREATE FUNCTION private.brizu_em_suporte()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM private.brizu_sessoes_de_suporte s WHERE s.session_id = private.brizu_sessao_de_agora()
  );
$fn$;

-- a sessão não é de suporte, ou é e ainda vale
CREATE FUNCTION private.brizu_suporte_vale(_sessao uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT NOT EXISTS (
    SELECT 1 FROM private.brizu_sessoes_de_suporte s
     WHERE s.session_id = _sessao
       AND NOT (
         s.encerrada_em IS NULL
         AND s.vale_ate > now()
         AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = s.ator AND r.role = 'super_admin')
         AND EXISTS (SELECT 1 FROM auth.sessions a WHERE a.id = s.ator_sessao AND a.user_id = s.ator)
         AND EXISTS (
           SELECT 1 FROM auth.users u
            WHERE u.id = s.ator AND u.deleted_at IS NULL
              AND (u.banned_until IS NULL OR u.banned_until <= now())
         )
       )
  );
$fn$;

-- encerrada ou vencida, não é de nenhum estabelecimento: o Realtime não passa pelo gancho e consulta só as políticas,
-- a cada mudança, com o token de quando a tela abriu
CREATE FUNCTION private.brizu_loja_do_suporte()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT CASE WHEN private.brizu_suporte_vale(s.session_id) THEN s.shop_id
              ELSE '00000000-0000-0000-0000-000000000000'::uuid END
    FROM private.brizu_sessoes_de_suporte s
   WHERE s.session_id = private.brizu_sessao_de_agora();
$fn$;

CREATE FUNCTION private.brizu_suporte_na_loja(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT NOT EXISTS (
    SELECT 1 FROM private.brizu_sessoes_de_suporte s
     WHERE s.session_id = private.brizu_sessao_de_agora()
       AND (s.shop_id IS DISTINCT FROM _shop_id OR NOT private.brizu_suporte_vale(s.session_id))
  );
$fn$;

-- o gancho já conferiu, neste pedido, que este token não é de suporte. Sem o gancho (Realtime, Storage) responde falso, e
-- quem chama consulta a tabela. Nunca nulo: "IF NOT is_shop_owner(...)" com nulo deixaria passar. Sem SET nem SECURITY DEFINER, para o Postgres embutir a comparação
CREATE FUNCTION private.brizu_sem_suporte()
RETURNS boolean
LANGUAGE sql
STABLE
AS $fn$
  -- a marca vazia (é como ela fica no pedido seguinte da mesma conexão) não vale nem para quem está sem token
  SELECT coalesce(nullif(pg_catalog.current_setting('brizu.sem_suporte', true), '')
                  OPERATOR(pg_catalog.=) pg_catalog.current_setting('request.jwt.claims', true), false);
$fn$;

-- 3) A sessão viva passa a exigir que a de suporte ainda valha (na definição em vigor)
-- troca um trecho na definição em vigor; para se ele não aparecer exatamente uma vez
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3453: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'public.brizu_sessao_viva()',
  'AND u.deleted_at IS NULL',
  'AND u.deleted_at IS NULL
       AND private.brizu_suporte_vale(s.id)');
-- quem abriu já provou o próprio segundo fator: o da pessoa não é pedido. Nada é gravado em brizu_sessao_confirmada: a sessão do
-- suporte não conta como conferida pela pessoa, nem libera a troca de nada dela. Só é lido por quem falta o fator
SELECT pg_temp.trocar(
  'public.brizu_sessao_viva()',
  'AND CASE
             WHEN EXISTS (SELECT 1 FROM private.brizu_segundo_fator_email e WHERE e.user_id = s.user_id)
               THEN EXISTS (SELECT 1 FROM private.brizu_sessao_confirmada c WHERE c.session_id = s.id AND c.user_id = s.user_id)
             WHEN s.aal::text IN (''aal2'', ''aal3'') THEN true
             WHEN EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id = s.user_id AND f.status::text = ''verified'')
               THEN EXISTS (SELECT 1 FROM private.brizu_sessao_confirmada c
                             WHERE c.session_id = s.id AND c.user_id = s.user_id AND c.meio <> ''codigo_email'')
             ELSE true
           END',
  'AND (CASE
             WHEN EXISTS (SELECT 1 FROM private.brizu_segundo_fator_email e WHERE e.user_id = s.user_id)
               THEN EXISTS (SELECT 1 FROM private.brizu_sessao_confirmada c WHERE c.session_id = s.id AND c.user_id = s.user_id)
             WHEN s.aal::text IN (''aal2'', ''aal3'') THEN true
             WHEN EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id = s.user_id AND f.status::text = ''verified'')
               THEN EXISTS (SELECT 1 FROM private.brizu_sessao_confirmada c
                             WHERE c.session_id = s.id AND c.user_id = s.user_id AND c.meio <> ''codigo_email'')
             ELSE true
           END OR private.brizu_em_suporte())');
-- a do suporte que venceu acabou: não é "falta o segundo fator" (20261124003414)
SELECT pg_temp.trocar(
  'public.brizu_segundo_fator_pendente()',
  'AND u.deleted_at IS NULL',
  'AND u.deleted_at IS NULL
       AND private.brizu_suporte_vale(s.id)');

-- o servidor precisa saber, numa ida só, se a sessão vale e se é de suporte
CREATE FUNCTION public.brizu_estado_da_sessao()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT CASE
    WHEN NOT public.brizu_sessao_viva() THEN
      CASE WHEN public.brizu_segundo_fator_pendente() THEN 'falta_fator' ELSE 'encerrada' END
    WHEN private.brizu_em_suporte() THEN 'suporte'
    ELSE 'viva'
  END;
$fn$;
COMMENT ON FUNCTION public.brizu_estado_da_sessao() IS
  'viva, encerrada, falta_fator (ainda deve o segundo fator) ou suporte (sessão aberta pela equipe do Brizu na conta de outra pessoa).';

-- 4) As portas da API que a sessão de suporte alcança. O que não está aqui é recusado, inclusive o que nascer
--    depois. tests/sql/sessao-de-suporte.sql cobra uma decisão para cada função exposta.
CREATE FUNCTION private.brizu_suporte_portas(_tipo text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $fn$
  SELECT CASE _tipo
    WHEN 'funcao' THEN ARRAY[
      'brizu_estado_da_sessao', 'brizu_sessao_viva', 'brizu_segundo_fator_pendente', 'brizu_suporte_situacao',
      'has_role', 'is_super_admin', 'is_shop_member', 'is_shop_owner', 'is_shop_manager', 'is_shop_staff',
      'is_shop_primary_owner', 'brizu_dona_da_loja', 'can_manage_inventory',
      'dz23_can_write', 'dz23_plan_state', 'dz23_shop_ready_for_booking',
      'brizu_feriados_nacionais', 'brizu_ramos_texto', 'my_professional_records',
      -- a única gravação por função: o expediente, que é configuração do estabelecimento
      'salvar_expediente_cas'
    ]
    -- gravação direta em tabela (POST, PATCH, DELETE): só configuração
    WHEN 'gravacao' THEN ARRAY[
      'services', 'business_hours', 'professional_services', 'whatsapp_templates', 'whatsapp_auto_replies'
    ]
    -- tabela sem estabelecimento que a sessão pode LER: catálogo comum e o cadastro da própria conta
    WHEN 'leitura_sem_loja' THEN ARRAY[
      'blog_categories', 'blog_posts', 'blog_tags', 'blog_post_tags', 'brizu_municipios',
      'brizu_feriados_regionais', 'plan_entitlements', 'profiles', 'user_roles'
    ]
    -- tabela do estabelecimento que a sessão pode LER, só nas linhas do escolhido. A que não está aqui nasce fechada; antes
    -- de pôr uma linha, confira que ela não guarda saúde, conversa nem chave
    WHEN 'leitura_da_loja' THEN ARRAY[
      -- agenda e equipe
      'appointment_holds', 'appointment_reminders', 'appointments', 'barber_schedule_blocks', 'barber_waiting_list',
      'brizu_bloqueios_semanais', 'business_hours', 'professional_regular_schedule', 'professional_services', 'professionals',
      'shop_members',
      -- cadastro, catálogo e página
      'automations', 'equipment', 'feature_flags', 'marketplace_analytics', 'products', 'protocol_templates',
      'public_services_cache', 'service_categories', 'service_consumption_templates', 'service_packages', 'services',
      'shop_news', 'shop_onboarding_state', 'shop_photos', 'shop_portfolio', 'shop_reviews', 'suppliers', 'support_departments',
      -- cliente: nome, contato, pacotes, pontos e avaliação
      'campaigns', 'client_group_members', 'client_groups', 'client_packages', 'clients', 'conversation_tags', 'coupon_redemptions',
      'coupons', 'loyalty_accounts', 'loyalty_redemptions', 'loyalty_rewards', 'loyalty_transactions', 'nps_responses',
      'recommended_returns', 'recovery_log', 'referrals', 'review_notifications', 'whatsapp_auto_replies',
      'whatsapp_campaign_recipients', 'whatsapp_campaigns', 'whatsapp_templates',
      -- dinheiro: ver, nunca mexer
      'actual_consumptions', 'barber_cancellation_policies', 'barber_no_show_events', 'cash_movements', 'cash_register_sessions',
      'comanda_items', 'comandas', 'commissions', 'customer_payments', 'finance_categories', 'finance_entries',
      'financial_ledger_entries', 'no_show_rules', 'payment_refunds', 'payment_settlements', 'pix_charges', 'stock_movements',
      'stripe_subscriptions', 'subscription_overrides', 'subscription_plans', 'subscriptions', 'tenant_payment_accounts'
    ]
    -- ficha de saúde, consentimento, retrato e pedido de privacidade do cliente final: nunca, nem se entrarem na lista de
    -- cima. Pode citar tabela que ainda não existe neste banco
    WHEN 'saude' THEN ARRAY[
      'aesthetic_anamnesis', 'atendidos_da_ficha', 'before_after_photos', 'brizu_observacoes_da_ficha',
      'brizu_observacoes_do_cliente', 'ficha_acessos', 'ficha_config_loja',
      'brow_mappings', 'brow_profiles', 'brow_service_records', 'chemical_history', 'client_consents',
      'client_photos', 'color_formulas', 'hair_profiles', 'lash_mappings', 'lash_profiles',
      'lash_service_records', 'lgpd_pedidos_titular', 'nail_extension_records', 'nail_profiles',
      'nail_service_records', 'procedure_records', 'protocol_executions', 'sofia_customer_profiles'
    ]
  END;
$fn$;

CREATE FUNCTION private.brizu_barrar_porta_no_suporte(_caminho text, _metodo text)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_funcao text := substring(_caminho FROM '^/rpc/([a-z0-9_]+)$');
  v_tabela text := substring(_caminho FROM '^/([a-z0-9_]+)$');
BEGIN
  IF NOT private.brizu_em_suporte() THEN
    -- vale só neste pedido e só para este token: ver brizu_sem_suporte
    PERFORM set_config('brizu.sem_suporte', current_setting('request.jwt.claims', true), true);
    RETURN;
  END IF;
  -- caminho que não dá para ler não casa com nenhuma das duas formas, e é recusado
  IF v_funcao = ANY (private.brizu_suporte_portas('funcao'))
     OR (v_tabela IS NOT NULL AND _metodo IN ('GET', 'HEAD', 'OPTIONS'))
     -- apagar serviço não tem volta: quem ajuda desativa
     OR (v_tabela = ANY (private.brizu_suporte_portas('gravacao')) AND NOT (v_tabela = 'services' AND _metodo = 'DELETE')) THEN
    RETURN;
  END IF;
  RAISE SQLSTATE 'PT403' USING MESSAGE = 'suporte_nao_pode';
END;
$fn$;

SELECT pg_temp.trocar(
  'public.brizu_barrar_sessao_revogada()',
  'END IF;',
  'END IF;
  PERFORM private.brizu_barrar_porta_no_suporte(
    current_setting(''request.path'', true), current_setting(''request.method'', true));');

-- 5) Só o estabelecimento escolhido, nas funções que respondem "esta pessoa manda aqui?". Elas rodam por linha em
--    quase toda política: a sessão comum, já conferida pelo gancho neste pedido, sai sem consultar tabela
DO $$
DECLARE
  f record;
BEGIN
  FOR f IN
    -- o corpo em vigor, sem contar espaços: se alguém o mudou, este passo tem de ser refeito sobre o novo
    SELECT l.funcao::regprocedure AS funcao, l.resumo FROM (VALUES
      ('public.is_shop_member(uuid,uuid)', 'b2889d772660148c11b86a4fd112f3c3'),
      ('public.is_shop_owner(uuid,uuid)', 'b5a149a6e1274b67354116f169a390c7'),
      ('public.is_shop_manager(uuid,uuid)', 'da7264b32cd259fb2ac685eff5d5a0a8'),
      ('public.is_shop_staff(uuid,uuid)', 'd5907d27f7a064f8eb6b5192f577e091'),
      ('public.is_shop_primary_owner(uuid,uuid)', '7489b05fd2924820cb19640db91e8627'),
      ('public.brizu_dona_da_loja(uuid,uuid)', '9524dd93d3ff70e96d816946b47c0aef'),
      ('public.can_manage_inventory(uuid)', '5e41228c3abceec0ffe9cb2132d53803')
    ) l (funcao, resumo)
  LOOP
    IF (SELECT md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) FROM pg_proc p WHERE p.oid = f.funcao) <> f.resumo THEN
      RAISE EXCEPTION '% mudou: refaça este passo sobre a definição nova', f.funcao;
    END IF;
  END LOOP;
END $$;
SELECT pg_temp.trocar(
  'public.is_shop_member(uuid,uuid)',
  '  SELECT (
    coalesce(auth.role()',
  '  SELECT (private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND (
    coalesce(auth.role()');
SELECT pg_temp.trocar(
  'public.is_shop_owner(uuid,uuid)',
  '  SELECT (
    coalesce(auth.role()',
  '  SELECT (private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND (
    coalesce(auth.role()');
SELECT pg_temp.trocar(
  'public.is_shop_manager(uuid,uuid)',
  '  SELECT (
    coalesce(auth.role()',
  '  SELECT (private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND (
    coalesce(auth.role()');
SELECT pg_temp.trocar(
  'public.is_shop_staff(uuid,uuid)',
  '  SELECT (
    coalesce(auth.role()',
  '  SELECT (private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND (
    coalesce(auth.role()');
SELECT pg_temp.trocar(
  'public.is_shop_primary_owner(uuid,uuid)',
  '  SELECT (
    coalesce(auth.role()',
  '  SELECT (private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND (
    coalesce(auth.role()');
SELECT pg_temp.trocar(
  'public.brizu_dona_da_loja(uuid,uuid)',
  '  SELECT (
    coalesce(auth.role()',
  '  SELECT (private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND (
    coalesce(auth.role()');
SELECT pg_temp.trocar(
  'public.can_manage_inventory(uuid)',
  '  SELECT auth.uid() IS NOT NULL AND (',
  '  SELECT (private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id)) AND auth.uid() IS NOT NULL AND (');

-- estas duas respondem pela pessoa, sem is_shop_*: diriam a situação do plano e o cadastro dela em outro estabelecimento
SELECT pg_temp.trocar(
  'public.dz23_plan_state(uuid)',
  'owner_shop.owner_id = auth.uid()',
  'owner_shop.owner_id = auth.uid() AND (private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id))');
SELECT pg_temp.trocar(
  'public.dz23_plan_state(uuid)',
  'member.user_id = auth.uid()',
  'member.user_id = auth.uid() AND (private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(_shop_id))');
SELECT pg_temp.trocar(
  'public.my_professional_records()',
  'professional.user_id = auth.uid()',
  'professional.user_id = auth.uid() AND (private.brizu_sem_suporte() OR private.brizu_suporte_na_loja(professional.shop_id))');

-- a ficha do cliente (20261124003176 e 003444) é lida por função que não passa pelas políticas: quem decide o papel ali
-- recusa por conta própria, para a saúde continuar fechada mesmo com o gancho desligado. Quem recriar brizu_ficha_papel
-- repete o trecho; o passo 165 do pós-voo e tests/sql/sessao-de-suporte.sql cobram
DO $$
BEGIN
  IF to_regprocedure('private.brizu_ficha_papel(uuid,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'aplique antes a 20261124003176 e a 20261124003444 (ficha do cliente): falta private.brizu_ficha_papel';
  END IF;
END $$;
SELECT pg_temp.trocar(
  'private.brizu_ficha_papel(uuid,uuid,uuid)',
  'IF _user_id IS NULL OR _shop_id IS NULL THEN',
  'IF private.brizu_em_suporte() OR _user_id IS NULL OR _shop_id IS NULL THEN');

-- 6) E em toda tabela, por política que RESTRINGE (vale por cima das que liberam). O gancho não basta: a leitura
--    encadeada do PostgREST, o Realtime e o Storage não passam pelo caminho da tabela.
CREATE FUNCTION private.brizu_suporte_fechar_tabelas()
RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $fn$
DECLARE
  t record;
  v_regra text;
  v_total integer := 0;
BEGIN
  FOR t IN
    SELECT c.oid, c.relname,
           EXISTS (SELECT 1 FROM pg_attribute a
                    WHERE a.attrelid = c.oid AND a.attname = 'shop_id' AND NOT a.attisdropped) AS da_loja
      FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relrowsecurity
       -- sem nenhuma política que libere, a tabela é só do servidor e já está fechada
       AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polpermissive)
       AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'brizu_no_suporte')
     ORDER BY c.relname
  LOOP
    v_regra := CASE
      WHEN t.relname = ANY (private.brizu_suporte_portas('leitura_sem_loja')) THEN NULL
      WHEN t.relname = ANY (private.brizu_suporte_portas('saude')) THEN 'NOT (SELECT private.brizu_em_suporte())'
      WHEN t.relname = 'shops' THEN
        '(SELECT private.brizu_loja_do_suporte()) IS NULL OR id = (SELECT private.brizu_loja_do_suporte())'
      WHEN t.da_loja AND t.relname = ANY (private.brizu_suporte_portas('leitura_da_loja')) THEN
        '(SELECT private.brizu_loja_do_suporte()) IS NULL OR shop_id = (SELECT private.brizu_loja_do_suporte())'
      ELSE 'NOT (SELECT private.brizu_em_suporte())'
    END;
    CONTINUE WHEN v_regra IS NULL;
    EXECUTE format('CREATE POLICY brizu_no_suporte ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (%s)',
                   t.relname, v_regra);
    v_total := v_total + 1;
  END LOOP;
  RETURN v_total;
END;
$fn$;
COMMENT ON FUNCTION private.brizu_suporte_fechar_tabelas() IS
  'Rode depois de criar tabela com RLS e as políticas dela: só acrescenta a do suporte às que ainda não têm.';
SELECT private.brizu_suporte_fechar_tabelas();

-- nenhum arquivo guardado (foto de cliente, antes e depois, mídia do WhatsApp) nem envio de arquivo
CREATE POLICY brizu_no_suporte ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT (SELECT private.brizu_em_suporte()));

-- a sessão do suporte nasce com login de agora: sem isto passaria na conferência das ações sensíveis (exportar clientes)
DO $$
BEGIN
  IF coalesce(pg_get_functiondef(to_regprocedure('private.brizu_login_recente()')) NOT LIKE '%/* [encaixe:recusa] */%', true) THEN
    RAISE EXCEPTION 'private.brizu_login_recente sem a âncora da recusa: aplique antes a 20261124003433';
  END IF;
END $$;
SELECT pg_temp.trocar(
  'private.brizu_login_recente()',
  '/* [encaixe:recusa] */',
  'AND NOT private.brizu_em_suporte() /* [encaixe:recusa] */');

-- o suporte não aceita os termos no lugar da pessoa (20261124003449). O gancho já recusa; aqui a função recusa por conta própria
SELECT pg_temp.trocar(
  'private.brizu_sessao_pode_aceitar()',
  'public.brizu_sessao_viva()',
  'public.brizu_sessao_viva() AND NOT private.brizu_em_suporte()');

-- 7) Senha, e-mail, telefone e exclusão parados enquanto houver suporte aberto. O Auth não diz de qual sessão
--    veio o pedido: por isso a trava é da CONTA.
CREATE FUNCTION private.brizu_recusa_por_suporte(_usuario uuid, _mudanca text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT 'suporte_aberto' WHERE EXISTS (
    SELECT 1 FROM private.brizu_sessoes_de_suporte s
     WHERE s.user_id = _usuario AND s.encerrada_em IS NULL AND s.vale_ate > now()
  );
$fn$;

-- As travas de auth.users e de auth.identities (ligar um login novo do Google ou da Apple deixaria a porta aberta depois do
-- suporte) são do resgate de conta, a 20261124003445: ela vem antes e as cria. Aqui se confere que são as combinadas e
-- entra só o motivo do suporte. Texto diferente poderia liberar antes de perguntar por ele
DO $$
DECLARE
  v_errada text;
BEGIN
  SELECT string_agg(e.nome, ', ') INTO v_errada
    FROM (VALUES
      ('private.brizu_recusa_credencial(uuid,text)', ARRAY[
        'BEGIN RETURN COALESCE(private.brizu_recusa_por_resgate(_usuario, _mudanca) /* [encaixe:motivo] */); END;',
        'BEGIN RETURN COALESCE(private.brizu_recusa_por_resgate(_usuario, _mudanca), private.brizu_recusa_por_numero(_usuario, _mudanca) /* [encaixe:motivo] */); END;']),
      ('private.brizu_guarda_identidade()', ARRAY[
        'DECLARE v_recusa text; BEGIN IF TG_OP = ''UPDATE'' AND NEW.user_id = OLD.user_id AND NEW.provider = OLD.provider AND NEW.provider_id = OLD.provider_id THEN RETURN NEW; END IF; '
        'v_recusa := COALESCE(CASE WHEN TG_OP <> ''INSERT'' THEN private.brizu_recusa_credencial(OLD.user_id, ''identidade'') END, '
        'CASE WHEN TG_OP <> ''DELETE'' THEN private.brizu_recusa_credencial(NEW.user_id, ''identidade'') END); '
        'IF v_recusa IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = ''insufficient_privilege'', MESSAGE = v_recusa; END IF; '
        'RETURN CASE WHEN TG_OP = ''DELETE'' THEN OLD ELSE NEW END; END;'])
    ) e (nome, corpos)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.nome)
   WHERE p.oid IS NULL OR NOT p.prosecdef OR btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g')) <> ALL (e.corpos);
  IF v_errada IS NOT NULL THEN
    RAISE EXCEPTION 'aplique antes a 20261124003445 (resgate de conta); falta ou não é a versão combinada: %', v_errada;
  END IF;
  -- a das credenciais tem de perguntar por brizu_recusa_credencial e olhar as cinco colunas
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('private.brizu_guarda_credencial()') AND p.prosecdef
       AND p.prosrc LIKE '%private.brizu_recusa_credencial(OLD.id, %'
       AND p.prosrc LIKE ALL (ARRAY['%OLD.encrypted_password%', '%OLD.email%', '%OLD.email_change%', '%OLD.phone%', '%OLD.phone_change%'])
  ) THEN
    RAISE EXCEPTION 'brizu_guarda_credencial falta ou não é a versão combinada: confira antes de seguir';
  END IF;
END $$;
SELECT pg_temp.trocar(
  'private.brizu_recusa_credencial(uuid,text)',
  ' /* [encaixe:motivo] */',
  ', private.brizu_recusa_por_suporte(_usuario, _mudanca) /* [encaixe:motivo] */');

-- fator novo, ou retirado, na janela do suporte: quem o criasse passaria a ter a conta
CREATE FUNCTION private.brizu_guarda_segundo_fator()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_recusa text;
BEGIN
  -- o uso do fator que a pessoa já tinha (last_challenged_at) não é mudança
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status
     AND NEW.secret IS NOT DISTINCT FROM OLD.secret AND NEW.user_id = OLD.user_id THEN
    RETURN NEW;
  END IF;
  -- a conta que está saindo inteira já passou pela trava dela
  IF TG_OP <> 'INSERT' THEN
    v_recusa := private.brizu_recusa_credencial(OLD.user_id, 'segundo_fator');
  END IF;
  -- fator que muda de dono mexe nas duas contas
  IF v_recusa IS NULL AND (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.user_id <> OLD.user_id)) THEN
    v_recusa := private.brizu_recusa_credencial(NEW.user_id, 'segundo_fator');
  END IF;
  IF v_recusa IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'insufficient_privilege', MESSAGE = v_recusa;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$fn$;

-- sem permissão para o gatilho, a migração segue e a entrada do suporte fica fechada (brizu_suporte_protegido)
DO $$
BEGIN
  IF has_table_privilege(current_user, 'auth.mfa_factors', 'TRIGGER') THEN
    CREATE TRIGGER aa_brizu_guarda_segundo_fator
      BEFORE INSERT OR UPDATE OR DELETE ON auth.mfa_factors
      FOR EACH ROW EXECUTE FUNCTION private.brizu_guarda_segundo_fator();
  ELSE
    RAISE WARNING 'brizu: sem permissão para o gatilho em auth.mfa_factors; a entrada do suporte fica fechada';
  END IF;
END $$;

-- 8) Abrir, ligar, encerrar e listar. Só o servidor chama; quem pede vai por argumento, já conferido lá, e é
--    conferido de novo aqui.
CREATE FUNCTION private.brizu_suporte_protegido()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT EXISTS (
           SELECT 1 FROM pg_db_role_setting d JOIN pg_roles r ON r.oid = d.setrole
            WHERE r.rolname = 'authenticator'
              AND d.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
              AND 'pgrst.db_pre_request=public.brizu_barrar_sessao_revogada' = ANY (d.setconfig))
     AND EXISTS (SELECT 1 FROM pg_trigger g
                  WHERE g.tgrelid = 'auth.users'::regclass AND g.tgname = 'aa_brizu_guarda_credencial'
                    AND g.tgenabled IN ('O', 'A') AND g.tgqual IS NULL
                    -- por linha, antes, em DELETE e UPDATE, com as cinco colunas
                    AND g.tgtype = 27 AND array_length(g.tgattr::int2[], 1) = 5
                    AND g.tgfoid = to_regprocedure('private.brizu_guarda_credencial()'))
     AND (SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('private.brizu_recusa_credencial(uuid,text)'))
         LIKE '%private.brizu_recusa_por_suporte(_usuario, _mudanca)%'
     AND EXISTS (SELECT 1 FROM pg_trigger g
                  WHERE g.tgrelid = 'auth.mfa_factors'::regclass AND g.tgname = 'aa_brizu_guarda_segundo_fator'
                    -- por linha, antes, em INSERT, UPDATE e DELETE, sem condição nem lista de colunas
                    AND g.tgenabled IN ('O', 'A') AND g.tgqual IS NULL AND g.tgtype = 31 AND g.tgattr::text = ''
                    AND g.tgfoid = to_regprocedure('private.brizu_guarda_segundo_fator()'))
     AND EXISTS (SELECT 1 FROM pg_trigger g
                  WHERE g.tgrelid = 'auth.identities'::regclass AND g.tgname = 'aa_brizu_guarda_identidade'
                    AND g.tgenabled IN ('O', 'A') AND g.tgqual IS NULL AND g.tgtype = 31 AND g.tgattr::text = ''
                    AND g.tgfoid = to_regprocedure('private.brizu_guarda_identidade()'))
     -- o que só a 20261124003514 fecha: até ela entrar, e se ela voltar, ninguém abre suporte
     AND NOT has_column_privilege('authenticated', 'public.barber_waiting_list', 'notes', 'SELECT')
     AND (SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('public.brizu_reconhecer_aparelho(text)'))
         LIKE '%private.brizu_em_suporte()%'
     AND NOT EXISTS (SELECT 1 FROM pg_class c
                      WHERE c.relnamespace = 'public'::regnamespace
                        AND c.relname IN ('client_booked_shops', 'client_booked_services', 'client_booked_professionals')
                        AND pg_get_viewdef(c.oid) NOT LIKE '%private.brizu_em_suporte()%');
$fn$;

-- abrir a sessão muda o último acesso do Auth: quando ele é o da entrada do suporte, vale o anterior da pessoa
CREATE FUNCTION private.brizu_acesso_da_pessoa(_usuario uuid, _no_auth timestamptz)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT CASE WHEN s.id IS NULL THEN _no_auth ELSE s.ultimo_acesso_antes END
    FROM (SELECT 1) um
    LEFT JOIN LATERAL (
      SELECT x.id, x.ultimo_acesso_antes FROM private.brizu_sessoes_de_suporte x
       WHERE x.user_id = _usuario
         AND _no_auth BETWEEN x.criada_em - interval '5 seconds' AND x.criada_em + interval '2 minutes'
       ORDER BY x.criada_em DESC LIMIT 1) s ON true;
$fn$;

-- as contas em que o último acesso do Auth foi o do suporte, com o da própria pessoa (para as listas da plataforma)
CREATE FUNCTION public.brizu_acessos_sem_o_suporte()
RETURNS TABLE (user_id uuid, ultimo_acesso timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT u.id, a.ultimo
    FROM auth.users u
    CROSS JOIN LATERAL (SELECT private.brizu_acesso_da_pessoa(u.id, u.last_sign_in_at) AS ultimo) a
   WHERE u.id IN (SELECT s.user_id FROM private.brizu_sessoes_de_suporte s)
     AND a.ultimo IS DISTINCT FROM u.last_sign_in_at;
$fn$;

CREATE FUNCTION public.brizu_suporte_preparar(
  _ator uuid, _ator_sessao uuid, _usuario uuid, _loja uuid, _motivo text,
  _ip text DEFAULT NULL, _navegador text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_email text;
  v_ultimo timestamptz;
  v_id uuid;
BEGIN
  IF NOT private.brizu_suporte_protegido() THEN
    RAISE EXCEPTION 'suporte_sem_trava';
  END IF;
  IF _ator IS NULL OR NOT coalesce(public.is_super_admin(_ator), false)
     OR NOT EXISTS (SELECT 1 FROM auth.sessions s
                     WHERE s.id = _ator_sessao AND s.user_id = _ator AND s.aal = 'aal2') THEN
    RAISE EXCEPTION 'suporte_sem_papel';
  END IF;
  SELECT u.email, private.brizu_acesso_da_pessoa(u.id, u.last_sign_in_at) INTO v_email, v_ultimo
    FROM auth.users u
   WHERE u.id = _usuario AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now())
     AND u.email <> '' AND u.email_confirmed_at IS NOT NULL
     FOR UPDATE;
  IF v_email IS NULL THEN
    RAISE EXCEPTION 'suporte_conta_indisponivel';
  END IF;
  IF _usuario = _ator
     OR EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = _usuario AND r.role = 'super_admin') THEN
    RAISE EXCEPTION 'suporte_conta_da_plataforma';
  END IF;
  IF _loja IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.shops s WHERE s.owner_id = _usuario)
       OR EXISTS (SELECT 1 FROM public.shop_members m WHERE m.user_id = _usuario)
       OR EXISTS (SELECT 1 FROM public.professionals p WHERE p.user_id = _usuario) THEN
      RAISE EXCEPTION 'suporte_escolha_a_loja';
    END IF;
  ELSIF NOT (EXISTS (SELECT 1 FROM public.shops s WHERE s.id = _loja AND s.owner_id = _usuario)
             OR EXISTS (SELECT 1 FROM public.shop_members m WHERE m.shop_id = _loja AND m.user_id = _usuario)
             OR EXISTS (SELECT 1 FROM public.professionals p WHERE p.shop_id = _loja AND p.user_id = _usuario)) THEN
    RAISE EXCEPTION 'suporte_loja_de_outra_pessoa';
  END IF;

  UPDATE private.brizu_sessoes_de_suporte SET encerrada_em = vale_ate
   WHERE user_id = _usuario AND encerrada_em IS NULL AND vale_ate <= now();
  IF EXISTS (SELECT 1 FROM private.brizu_sessoes_de_suporte WHERE user_id = _usuario AND encerrada_em IS NULL) THEN
    RAISE EXCEPTION 'suporte_ja_aberto';
  END IF;

  -- dois minutos para o servidor obter a sessão; ligada, passa a valer 30
  INSERT INTO private.brizu_sessoes_de_suporte
    (user_id, shop_id, ator, ator_sessao, motivo, vale_ate, ultimo_acesso_antes)
  VALUES (_usuario, _loja, _ator, _ator_sessao, btrim(_motivo), now() + interval '2 minutes', v_ultimo)
  RETURNING id INTO v_id;
  INSERT INTO public.platform_audit_log
    (action, actor_id, target_user_id, target_shop_id, reason, metadata, ip_address, user_agent)
  VALUES ('support.session_opened', _ator, _usuario, _loja, btrim(_motivo),
          jsonb_build_object('suporte_id', v_id), _ip, _navegador);
  RETURN jsonb_build_object('id', v_id, 'email', v_email);
END;
$fn$;

CREATE FUNCTION public.brizu_suporte_ligar(_id uuid, _sessao uuid)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_ate timestamptz;
BEGIN
  UPDATE private.brizu_sessoes_de_suporte s
     SET session_id = _sessao, vale_ate = now() + interval '30 minutes'
   WHERE s.id = _id AND s.session_id IS NULL AND s.encerrada_em IS NULL AND s.vale_ate > now()
     AND private.brizu_suporte_protegido()
     -- a sessão é mesmo desta conta e nasceu depois do pedido
     AND EXISTS (SELECT 1 FROM auth.sessions a
                  WHERE a.id = _sessao AND a.user_id = s.user_id AND a.created_at >= s.criada_em - interval '5 seconds')
  RETURNING s.vale_ate INTO v_ate;
  IF v_ate IS NULL THEN
    RAISE EXCEPTION 'suporte_nao_ligou';
  END IF;
  -- a pessoa recebe o e-mail do suporte, com o motivo; o de "aparelho novo" (20261124003434) falaria da mesma entrada
  DELETE FROM private.brizu_avisos_por_email a
   USING private.brizu_sessoes_de_suporte s
   WHERE s.id = _id AND a.user_id = s.user_id AND a.tipo = 'conta.entrada_nova' AND a.dados ->> 'sessao' = _sessao::text;
  RETURN v_ate;
END;
$fn$;

-- encerra quem abriu, a própria pessoa ou quem é dona do estabelecimento. Da aba do suporte, quem pede tem o
-- token da outra pessoa: _pelo_suporte faz o registro ficar no nome de quem abriu.
CREATE FUNCTION public.brizu_suporte_encerrar(_id uuid, _quem uuid, _pelo_suporte boolean DEFAULT false)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v private.brizu_sessoes_de_suporte;
BEGIN
  SELECT * INTO v FROM private.brizu_sessoes_de_suporte WHERE id = _id FOR UPDATE;
  IF v.id IS NULL OR NOT (
       _quem IN (v.ator, v.user_id)
       OR EXISTS (SELECT 1 FROM public.shops s WHERE s.id = v.shop_id AND s.owner_id = _quem)
       OR EXISTS (SELECT 1 FROM public.shop_members m
                   WHERE m.shop_id = v.shop_id AND m.user_id = _quem AND m.role = 'owner')) THEN
    RAISE EXCEPTION 'suporte_nao_encontrado';
  END IF;
  IF v.encerrada_em IS NOT NULL THEN
    RETURN false;
  END IF;
  IF _pelo_suporte THEN
    _quem := v.ator;
  END IF;
  UPDATE private.brizu_sessoes_de_suporte SET encerrada_em = now(), encerrada_por = _quem WHERE id = _id;
  -- apagar a sessão derruba também o Realtime e a renovação
  DELETE FROM auth.sessions WHERE id = v.session_id;
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('support.session_closed', _quem, v.user_id, v.shop_id, jsonb_build_object('suporte_id', _id));
  RETURN true;
END;
$fn$;

-- o que a pessoa, ou quem é dona do estabelecimento, vê: quando e por quê, nunca quem da equipe
CREATE FUNCTION public.brizu_suporte_da_conta(_quem uuid)
RETURNS TABLE (id uuid, loja text, motivo text, criada_em timestamptz, vale_ate timestamptz,
               encerrada_em timestamptz, aberta boolean, na_minha_conta boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT s.id, l.name, s.motivo, s.criada_em, s.vale_ate, s.encerrada_em,
         s.encerrada_em IS NULL AND s.vale_ate > now(), s.user_id = _quem
    FROM private.brizu_sessoes_de_suporte s
    LEFT JOIN public.shops l ON l.id = s.shop_id
   WHERE s.user_id = _quem
      OR l.owner_id = _quem
      OR EXISTS (SELECT 1 FROM public.shop_members m
                  WHERE m.shop_id = s.shop_id AND m.user_id = _quem AND m.role = 'owner')
   ORDER BY s.criada_em DESC
   LIMIT 50;
$fn$;

-- a faixa da tela: em qual estabelecimento, e até quando
CREATE FUNCTION public.brizu_suporte_situacao()
RETURNS TABLE (id uuid, loja_id uuid, loja text, vale_ate timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT s.id, s.shop_id, l.name, s.vale_ate
    FROM private.brizu_sessoes_de_suporte s
    LEFT JOIN public.shops l ON l.id = s.shop_id
   WHERE s.session_id = private.brizu_sessao_de_agora() AND private.brizu_suporte_vale(s.session_id);
$fn$;

-- a que venceu, ou cujo autor saiu, é apagada do Auth: sem isso ela seguiria renovando o token
CREATE FUNCTION private.brizu_suporte_derrubar_vencidas()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_total integer;
BEGIN
  WITH fim AS (
    UPDATE private.brizu_sessoes_de_suporte s SET encerrada_em = least(now(), s.vale_ate)
     WHERE s.encerrada_em IS NULL
       AND (s.vale_ate <= now() OR (s.session_id IS NOT NULL AND NOT private.brizu_suporte_vale(s.session_id)))
    RETURNING s.session_id
  ), fora AS (
    DELETE FROM auth.sessions a USING fim WHERE a.id = fim.session_id RETURNING 1
  )
  SELECT count(*) INTO v_total FROM fim;
  RETURN v_total;
END;
$fn$;
SELECT cron.schedule('brizu-suporte-vencido', '* * * * *', 'SELECT private.brizu_suporte_derrubar_vencidas()');

-- 9) "Baixar meus dados" (LGPD) traz também quem entrou na conta, pelas âncoras da 20261124003383
CREATE FUNCTION private.brizu_exportar_acessos_do_suporte(_user_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT jsonb_build_object('acessos_do_suporte', coalesce(jsonb_agg(jsonb_build_object(
           'loja', l.name, 'motivo', s.motivo, 'comecou_em', s.criada_em,
           'terminou_em', coalesce(s.encerrada_em, s.vale_ate)) ORDER BY s.criada_em), '[]'::jsonb))
    FROM private.brizu_sessoes_de_suporte s
    LEFT JOIN public.shops l ON l.id = s.shop_id
   WHERE s.user_id = _user_id;
$fn$;

SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '/* [encaixe:secao] */',
  'v_oito := v_oito || private.brizu_exportar_acessos_do_suporte(_user_id);
  /* [encaixe:secao] */');
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '/* [encaixe:explicacao] */',
  ', ''acessos_do_suporte'', ''Quando a equipe do Brizu entrou na sua conta para ajudar, em qual estabelecimento e por quê.''
        /* [encaixe:explicacao] */');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

-- 10) Permissões
REVOKE ALL ON FUNCTION
  private.brizu_sessao_de_agora(), private.brizu_em_suporte(), private.brizu_loja_do_suporte(),
  private.brizu_suporte_na_loja(uuid), private.brizu_sem_suporte(), private.brizu_suporte_vale(uuid),
  private.brizu_suporte_portas(text),
  private.brizu_barrar_porta_no_suporte(text, text), private.brizu_suporte_fechar_tabelas(),
  private.brizu_recusa_por_suporte(uuid, text), private.brizu_guarda_segundo_fator(), private.brizu_suporte_protegido(),
  private.brizu_suporte_derrubar_vencidas(), private.brizu_exportar_acessos_do_suporte(uuid),
  private.brizu_acesso_da_pessoa(uuid, timestamptz),
  public.brizu_estado_da_sessao(), public.brizu_suporte_situacao(),
  public.brizu_suporte_preparar(uuid, uuid, uuid, uuid, text, text, text), public.brizu_suporte_ligar(uuid, uuid),
  public.brizu_suporte_encerrar(uuid, uuid, boolean), public.brizu_suporte_da_conta(uuid),
  public.brizu_acessos_sem_o_suporte()
  FROM PUBLIC, anon, authenticated, service_role;
-- as políticas e o gancho rodam como quem chama; nenhuma devolve dado de outra pessoa
GRANT EXECUTE ON FUNCTION private.brizu_em_suporte(), private.brizu_loja_do_suporte(),
  private.brizu_barrar_porta_no_suporte(text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_estado_da_sessao() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_suporte_situacao() TO authenticated;
GRANT EXECUTE ON FUNCTION
  public.brizu_suporte_preparar(uuid, uuid, uuid, uuid, text, text, text), public.brizu_suporte_ligar(uuid, uuid),
  public.brizu_suporte_encerrar(uuid, uuid, boolean), public.brizu_suporte_da_conta(uuid),
  public.brizu_acessos_sem_o_suporte() TO service_role;

-- 11) Prova
DO $$
DECLARE
  v_antes text := current_setting('request.jwt.claims', true);
  v_faltam text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO v_faltam
    FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relrowsecurity
     AND c.relname <> ALL (private.brizu_suporte_portas('leitura_sem_loja'))
     AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polpermissive)
     AND NOT EXISTS (SELECT 1 FROM pg_policy p
                      WHERE p.polrelid = c.oid AND p.polname = 'brizu_no_suporte' AND NOT p.polpermissive);
  IF v_faltam IS NOT NULL THEN
    RAISE EXCEPTION 'tabelas abertas à sessão de suporte: %', v_faltam;
  END IF;
  -- a de saúde fica de fora: ela cita tabelas de outras frentes, e nome errado nela não abre nada (o que não é listado nasce fechado)
  SELECT string_agg(n, ', ') INTO v_faltam
    FROM unnest(private.brizu_suporte_portas('leitura_da_loja') || private.brizu_suporte_portas('gravacao')
                || private.brizu_suporte_portas('leitura_sem_loja')) n
   WHERE to_regclass('public.' || n) IS NULL;
  IF v_faltam IS NOT NULL THEN
    RAISE EXCEPTION 'tabelas da lista que não existem: %', v_faltam;
  END IF;
  -- a sessão comum segue sem nenhuma barreira
  PERFORM set_config('request.jwt.claims', jsonb_build_object(
    'role', 'authenticated', 'sub', gen_random_uuid(), 'session_id', gen_random_uuid())::text, true);
  IF private.brizu_em_suporte() OR private.brizu_loja_do_suporte() IS NOT NULL
     OR NOT private.brizu_suporte_na_loja(gen_random_uuid()) THEN
    RAISE EXCEPTION 'sessão comum tratada como suporte';
  END IF;
  PERFORM private.brizu_barrar_porta_no_suporte('/rpc/qualquer', 'POST');
  PERFORM set_config('request.jwt.claims', coalesce(v_antes, ''), true);
END $$;

COMMIT;
