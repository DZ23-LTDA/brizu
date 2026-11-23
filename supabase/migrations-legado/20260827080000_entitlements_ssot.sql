-- =====================================================================
-- ENTITLEMENTS — SSOT server-side (P0 comercial)
--
-- ANTES desta migration, medido em produção:
--   * 0 policies de RLS referenciavam plano ou trial;
--   * tierHasFeature() e PLANS[].limits não tinham UM ÚNICO chamador;
--   * has_active_plan/get_effective_plan não eram chamados por ninguém;
--   * use-tenant-modules filtrava um BEAUTY_NAVIGATION vazio, sobre uma
--     feature_flags com 0 linhas.
--   Ou seja: trial vencido mantinha escrita completa, e um Starter tinha acesso
--   a tudo que o Premium vende. A matriz comercial era um documento de marketing.
--
-- Esta migration junta MARKETING_PROMISE = PLAN_CATALOG = ENTITLEMENT_ENGINE
-- numa única fonte no banco, que é onde o dado é escrito — os dois apps falam
-- com o PostgREST direto do navegador, então trava só na API seria contornável.
--
-- Promessa pública que esta migration implementa (Barber /planos):
--   "Sua conta entra em modo de leitura. Você pode escolher qualquer um dos
--    nossos planos para continuar gerenciando sua agenda. Seus dados nunca são
--    excluídos."  -> SELECT e DELETE seguem livres; INSERT e UPDATE travam.
-- =====================================================================

-- =====================================================================
-- SSOT DE ENTITLEMENT — motor no BANCO (a única autoridade possível aqui)
--
-- Por que no banco e não só na API: os dois apps falam com o PostgREST
-- DIRETAMENTE do navegador em boa parte das telas administrativas. Uma trava
-- só no servidor de aplicação seria contornável chamando o PostgREST na mão.
-- A autoridade tem que estar onde o dado é escrito: RLS.
--
-- Peças:
--   plan_entitlements     catálogo (vertical, tier, feature) — o MESMO conteúdo
--                         que a página pública vende. É a SSOT.
--   dz23_plan_state()     resolve tier + status + trial de UMA loja
--   dz23_has_entitlement() a loja pode usar ESTA feature agora?
--   dz23_can_write()      a loja pode ESCREVER (trial vivo / plano em dia)?
--
-- service_role tem BYPASSRLS (conferido), então webhook de cobrança, worker e
-- rotina administrativa continuam funcionando com o trial vencido — é assim que
-- a renovação consegue destravar a conta.
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.plan_entitlements (
  vertical    text NOT NULL CHECK (vertical IN ('BARBER','BEAUTY')),
  -- 'growth'/'business' são nomes da taxonomia INTERNA da plataforma (super-admin),
  -- que não são vendidos mas PODEM acabar em shops.plan. Entram aqui para que uma
  -- loja criada pelo painel interno não fique sem nenhuma linha de catálogo — o que
  -- a trancaria por completo. Divergência registrada (D-6).
  tier        text NOT NULL CHECK (tier IN ('trial','free','starter','pro','premium','enterprise','growth','business')),
  feature     text NOT NULL,
  included    boolean NOT NULL DEFAULT true,
  limit_value integer,           -- NULL = ilimitado quando included
  promise_ref text,              -- onde essa promessa é feita ao público
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (vertical, tier, feature)
);
COMMENT ON TABLE public.plan_entitlements IS
  'SSOT de entitlement: o que cada plano de cada vertical inclui. Espelha a promessa pública (promise_ref).';

ALTER TABLE public.plan_entitlements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "plan_entitlements: leitura pública do catálogo" ON public.plan_entitlements;
CREATE POLICY "plan_entitlements: leitura pública do catálogo"
  ON public.plan_entitlements FOR SELECT TO anon, authenticated USING (true);
-- escrita: nunca pelo cliente. service_role (BYPASSRLS) e super_admin.
DROP POLICY IF EXISTS "plan_entitlements: super_admin administra" ON public.plan_entitlements;
CREATE POLICY "plan_entitlements: super_admin administra"
  ON public.plan_entitlements FOR ALL TO authenticated
  USING (public.has_role(auth.uid(),'super_admin'::public.app_role))
  WITH CHECK (public.has_role(auth.uid(),'super_admin'::public.app_role));
REVOKE ALL ON public.plan_entitlements FROM PUBLIC;
GRANT SELECT ON public.plan_entitlements TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.plan_entitlements TO service_role;

-- ---------------------------------------------------------------------
-- Estado do plano de uma loja. Uma única definição de "trial vencido".
-- access:
--   FULL       plano pago em dia
--   TRIAL      dentro dos 14 dias
--   GRACE      past_due dentro da tolerância (o pagamento falhou, não o cliente)
--   RESTRICTED trial vencido, cancelado ou past_due fora da tolerância
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.dz23_plan_state(_shop_id uuid)
RETURNS TABLE(
  vertical text, tier text, status text, trial_ends_at timestamptz,
  in_trial boolean, access text
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH s AS (
    SELECT sh.id, sh.business_type, sh.plan_status, sh.trial_ends_at, sh.plan_expires_at,
           public.dz23_vertical_for_business_type(sh.business_type) AS vertical
    FROM public.shops sh WHERE sh.id = _shop_id
  ),
  eff AS (SELECT * FROM public.get_effective_plan(_shop_id) LIMIT 1),
  cancel_override AS (
    SELECT true AS canceled FROM public.subscription_overrides o
    WHERE o.shop_id = _shop_id AND o.active AND o.action = 'cancel'
      AND (o.expires_at IS NULL OR o.expires_at > now())
    LIMIT 1
  )
  SELECT
    s.vertical,
    lower(coalesce(eff.plan, 'free')) AS tier,
    CASE WHEN (SELECT canceled FROM cancel_override) THEN 'canceled'
         ELSE lower(coalesce(s.plan_status,'active')) END AS status,
    s.trial_ends_at,
    (s.trial_ends_at IS NOT NULL AND s.trial_ends_at > now()) AS in_trial,
    CASE
      WHEN (SELECT canceled FROM cancel_override) THEN 'RESTRICTED'
      WHEN lower(coalesce(s.plan_status,'active')) IN ('canceled','cancelled') THEN 'RESTRICTED'
      WHEN lower(coalesce(s.plan_status,'active')) = 'past_due'
        THEN CASE WHEN s.plan_expires_at IS NULL OR s.plan_expires_at > now() - interval '7 days'
                  THEN 'GRACE' ELSE 'RESTRICTED' END
      -- plano pago de verdade (não 'free') e em dia
      WHEN lower(coalesce(eff.plan,'free')) <> 'free'
           AND lower(coalesce(s.plan_status,'active')) = 'active'
           AND (s.plan_expires_at IS NULL OR s.plan_expires_at > now())
        THEN 'FULL'
      -- ainda no trial
      WHEN s.trial_ends_at IS NOT NULL AND s.trial_ends_at > now() THEN 'TRIAL'
      ELSE 'RESTRICTED'
    END AS access
  FROM s LEFT JOIN eff ON true;
$function$;
ALTER FUNCTION public.dz23_plan_state(uuid) OWNER TO supabase_admin;
REVOKE ALL ON FUNCTION public.dz23_plan_state(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dz23_plan_state(uuid) TO PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- A loja pode ESCREVER agora? (trial vivo, plano em dia ou tolerância)
-- Leitura NUNCA depende disto: trial vencido não destrói nem esconde dado —
-- o cliente continua vendo, exportando, pagando e saindo.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.dz23_can_write(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(
    (SELECT st.access IN ('FULL','TRIAL','GRACE') FROM public.dz23_plan_state(_shop_id) st),
    false)
  -- service_role/admin não passam por aqui (BYPASSRLS), mas deixamos explícito
  OR coalesce(auth.role(),'') = 'service_role'
  OR session_user IN ('supabase_admin','postgres');
$function$;
ALTER FUNCTION public.dz23_can_write(uuid) OWNER TO supabase_admin;
REVOKE ALL ON FUNCTION public.dz23_can_write(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dz23_can_write(uuid) TO PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- A loja tem direito a ESTA feature agora?
-- No trial, vale a linha de tier 'trial' do catálogo (é o que a página vende).
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.dz23_has_entitlement(_shop_id uuid, _feature text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce((
    SELECT e.included
    FROM public.dz23_plan_state(_shop_id) st
    JOIN public.plan_entitlements e
      ON e.vertical = st.vertical
     AND e.feature  = _feature
     AND e.tier     = CASE WHEN st.access = 'TRIAL' THEN 'trial' ELSE st.tier END
    WHERE st.access IN ('FULL','TRIAL','GRACE')
    LIMIT 1
  ), false)
  OR coalesce(auth.role(),'') = 'service_role'
  OR session_user IN ('supabase_admin','postgres');
$function$;
ALTER FUNCTION public.dz23_has_entitlement(uuid, text) OWNER TO supabase_admin;
REVOKE ALL ON FUNCTION public.dz23_has_entitlement(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dz23_has_entitlement(uuid, text) TO PUBLIC, anon, authenticated, service_role;

-- Limite numérico (ex.: "Até 5 profissionais"). NULL = ilimitado.
CREATE OR REPLACE FUNCTION public.dz23_entitlement_limit(_shop_id uuid, _feature text)
RETURNS integer
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT e.limit_value
  FROM public.dz23_plan_state(_shop_id) st
  JOIN public.plan_entitlements e
    ON e.vertical = st.vertical
   AND e.feature  = _feature
   AND e.tier     = CASE WHEN st.access = 'TRIAL' THEN 'trial' ELSE st.tier END
  LIMIT 1;
$function$;
ALTER FUNCTION public.dz23_entitlement_limit(uuid, text) OWNER TO supabase_admin;
REVOKE ALL ON FUNCTION public.dz23_entitlement_limit(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dz23_entitlement_limit(uuid, text) TO PUBLIC, anon, authenticated, service_role;

-- =====================================================================
-- SEED DA SSOT — espelha a PROMESSA PÚBLICA VIGENTE, nada além dela.
--
-- Fonte de cada linha em promise_ref. Onde duas fontes públicas se contradizem,
-- vale a superfície de COMPRA (o card de plano, que fica ao lado do preço e do
-- botão), e a divergência está registrada no relatório da auditoria.
--
-- Decisões registradas:
--  * TRIAL = todos os recursos. Fonte: /faq do Barber ("acesso total a todos os
--    recursos (incluindo IA Sofia)") e /faq do Beleza ("acesso aos recursos,
--    incluindo a IA Sofia"). O accordion de /planos diz "todos os recursos do
--    plano Pro" — divergência D-2, e a promessa mais ampla é a que vale.
--  * "Campanhas de reativação" está INCLUÍDA no Pro pelo card; a tabela
--    comparativa da mesma página marca Pro sem "Marketing & Campanhas"
--    (divergência D-4). Vale o card.
--  * Limite de profissionais: só o BARBER publica (1/5/15/ilimitado). O BELEZA
--    não publica limite nenhum — então NÃO inventamos limite para o Beleza.
--  * 'free' não é um plano vendido: fica sem nenhuma feature. Uma loja 'free'
--    opera pelo TRIAL e, quando ele vence, entra em modo de leitura — que é
--    exatamente o que /planos promete.
--  * 'growth' e 'business' são nomes da taxonomia INTERNA da plataforma
--    (super-admin), não vendidos. Ficam mapeados como pro/premium para não
--    trancar uma loja criada pelo painel interno. Divergência D-6.
-- =====================================================================

DELETE FROM public.plan_entitlements;

-- ---- features do produto (chaves usadas pelos portões e pela API) ----
-- agenda, clientes, caixa, relatorios_basicos, lembretes, whatsapp, link_agendamento
--   -> vendidas desde o STARTER
-- sofia, fidelidade, comissoes, marketing, cupons, pagamento_sinal, app_cliente
--   -> vendidas a partir do PRO
-- estoque, comandas, relatorios_avancados, acessos_granulares
--   -> vendidas a partir do PREMIUM
-- multi_unidade, api, gerente_conta
--   -> só ENTERPRISE
-- pacotes, automacoes, blog, marketplace, google_calendar
--   -> não recebem atribuição de plano em nenhuma fonte pública: liberadas em
--      todos os planos (não se restringe o que não se vendeu como restrito).

INSERT INTO public.plan_entitlements(vertical,tier,feature,included,limit_value,promise_ref)
SELECT v.vertical, t.tier, f.feature,
       CASE
         WHEN t.tier = 'trial'  THEN true                        -- /faq: acesso total
         WHEN t.tier = 'free'   THEN false                       -- não é plano vendido
         WHEN f.min_rank <= t.rank THEN true
         ELSE false
       END,
       NULL::integer,
       f.promise_ref
FROM (VALUES ('BARBER'),('BEAUTY')) AS v(vertical)
CROSS JOIN (VALUES
    ('trial',3),('free',0),('starter',1),('pro',2),('premium',3),('enterprise',4),
    ('growth',2),('business',3)          -- aliases da taxonomia interna (D-6)
  ) AS t(tier, rank)
CROSS JOIN (VALUES
    -- feature,               rank mínimo, promise_ref
    ('agenda',               1, 'planos: "Agenda online inteligente"'),
    ('link_agendamento',     1, 'planos: "Link de agendamento personalizado"'),
    ('lembretes',            1, 'planos: "Lembretes automáticos no WhatsApp"'),
    ('whatsapp',             1, 'faq: "integração de WhatsApp já está inclusa nos planos"'),
    ('caixa',                1, 'planos: "Controle de caixa simples"'),
    ('clientes',             1, 'planos: "Cadastro de clientes"'),
    ('relatorios_basicos',   1, 'planos: "Relatórios básicos"'),
    ('sofia',                2, 'planos Pro: "IA Sofia atendendo 24h por dia" (excluída do Starter)'),
    ('comissoes',            2, 'planos Pro: "Comissões automáticas por serviço"'),
    ('fidelidade',           2, 'planos Pro: "Programa de fidelidade e cashback"'),
    ('pagamento_sinal',      2, 'planos Pro: "Sinal via PIX contra no-show"'),
    ('marketing',            2, 'planos Pro: "Campanhas de reativação" (card; tabela comparativa diverge — D-4)'),
    ('cupons',              2, 'funcionalidades: "Disparo de cupons e promoções segmentadas" sob Campanhas'),
    ('app_cliente',          2, 'planos Pro: "App exclusivo para o cliente"'),
    ('estoque',              3, 'planos Premium: "Gestão de estoque e comandas" (excluída de Starter e Pro)'),
    ('comandas',             3, 'planos Premium: "Gestão de estoque e comandas"'),
    ('relatorios_avancados', 3, 'planos Premium: "Relatórios gerenciais avançados"'),
    ('acessos_granulares',   3, 'planos Premium: "Perfis de acesso granulares"'),
    ('metas_faturamento',    3, 'planos Premium: "Metas de faturamento por profissional" (sem implementação)'),
    ('clube_assinatura',     3, 'planos Premium: "Clube de assinatura recorrente" (Beleza não tem tela — D-11)'),
    ('multi_unidade',        4, 'planos Enterprise: "Gestão multi-unidades consolidada" (sem implementação)'),
    ('api',                  4, 'planos Enterprise: "Integrações via API" (sem implementação)'),
    ('gerente_conta',        4, 'planos Enterprise: "Gerente de conta dedicado"'),
    -- sem atribuição de plano em nenhuma fonte pública -> livres em todo plano vendido
    ('pacotes',              1, 'sem atribuição de plano em fonte pública'),
    ('automacoes',           1, 'sem atribuição de plano em fonte pública'),
    ('google_calendar',      1, 'sem atribuição de plano em fonte pública'),
    ('marketplace',          1, 'sem atribuição de plano em fonte pública'),
    ('blog',                 1, 'sem atribuição de plano em fonte pública')
  ) AS f(feature, min_rank, promise_ref);

-- ---- limite de profissionais: SOMENTE o Barber publica ----
-- "Profissionais | 1 | Até 5 | Até 15 | Ilimitados" (tabela comparativa de /planos).
-- NULL = sem limite publicado.
UPDATE public.plan_entitlements SET limit_value = 1,
       promise_ref = 'planos (tabela): "Profissionais | 1" no Starter'
 WHERE vertical='BARBER' AND tier='starter' AND feature='profissionais_limite';
INSERT INTO public.plan_entitlements(vertical,tier,feature,included,limit_value,promise_ref) VALUES
 ('BARBER','starter','profissionais_limite',true,1,   'planos (tabela): "Profissionais: 1"'),
 ('BARBER','pro','profissionais_limite',true,5,       'planos (tabela): "Até 5"'),
 ('BARBER','growth','profissionais_limite',true,5,    'alias interno de pro (D-6)'),
 ('BARBER','premium','profissionais_limite',true,15,  'planos (tabela): "Até 15"'),
 ('BARBER','business','profissionais_limite',true,15, 'alias interno de premium (D-6)'),
 ('BARBER','enterprise','profissionais_limite',true,NULL,'planos (tabela): "Ilimitados"'),
 ('BARBER','trial','profissionais_limite',true,NULL,  'trial não publica limite'),
 ('BARBER','free','profissionais_limite',false,0,     'free não é plano vendido'),
 -- BELEZA: nenhuma fonte pública publica limite. Não inventamos.
 ('BEAUTY','starter','profissionais_limite',true,NULL,'Beleza não publica limite de profissionais'),
 ('BEAUTY','pro','profissionais_limite',true,NULL,    'Beleza não publica limite de profissionais'),
 ('BEAUTY','growth','profissionais_limite',true,NULL, 'Beleza não publica limite de profissionais'),
 ('BEAUTY','premium','profissionais_limite',true,NULL,'Beleza não publica limite de profissionais'),
 ('BEAUTY','business','profissionais_limite',true,NULL,'Beleza não publica limite de profissionais'),
 ('BEAUTY','enterprise','profissionais_limite',true,NULL,'Beleza não publica limite de profissionais'),
 ('BEAUTY','trial','profissionais_limite',true,NULL,  'trial não publica limite'),
 ('BEAUTY','free','profissionais_limite',false,0,     'free não é plano vendido')
ON CONFLICT (vertical,tier,feature) DO UPDATE
  SET included=EXCLUDED.included, limit_value=EXCLUDED.limit_value, promise_ref=EXCLUDED.promise_ref;

-- Limite numérico publicado (hoje só o Barber publica: 1 / 5 / 15 / ilimitado).
-- NULL = sem limite publicado -> não restringe (o Beleza não publica nenhum).
CREATE OR REPLACE FUNCTION public.dz23_within_professional_limit(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN coalesce(auth.role(),'') = 'service_role' THEN true
    WHEN session_user IN ('supabase_admin','postgres') THEN true
    ELSE (
      WITH lim AS (SELECT public.dz23_entitlement_limit(_shop_id,'profissionais_limite') AS v)
      SELECT (SELECT v FROM lim) IS NULL
          OR (SELECT count(*) FROM public.professionals p
               WHERE p.shop_id = _shop_id AND coalesce(p.active,true)) < (SELECT v FROM lim)
    )
  END;
$function$;
ALTER FUNCTION public.dz23_within_professional_limit(uuid) OWNER TO supabase_admin;
REVOKE ALL ON FUNCTION public.dz23_within_professional_limit(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dz23_within_professional_limit(uuid) TO PUBLIC, anon, authenticated, service_role;

-- O limite vale só na CRIAÇÃO. Editar ou desativar um profissional existente
-- continua livre — senão uma loja que fez downgrade ficaria impedida até de
-- arrumar o próprio cadastro para caber no plano.
DROP POLICY IF EXISTS dz23_professional_limit ON public.professionals;
CREATE POLICY dz23_professional_limit ON public.professionals
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.dz23_within_professional_limit(shop_id));

-- =====================================================================
-- PORTÕES DE ENTITLEMENT — policies RESTRICTIVE
--
-- RESTRICTIVE faz AND com as policies permissivas que já existem, então nenhuma
-- policy atual precisa ser reescrita (e nenhuma regra de tenant é afrouxada).
--
-- Forma escolhida: USING (true) + WITH CHECK (<regra>).
--   SELECT  -> livre   (trial vencido NÃO esconde nem destrói dado; exportar continua possível)
--   DELETE  -> livre   (o dado é do cliente)
--   INSERT  -> travado
--   UPDATE  -> travado
--
-- service_role tem BYPASSRLS: webhook de cobrança, worker e rotina administrativa
-- seguem escrevendo — é assim que o pagamento consegue destravar a conta.
--
-- FORA dos portões de propósito (o cliente precisa disso para converter/renovar
-- ou para sair): shops, shop_members, shop_secrets, business_hours, pix_charges,
-- payment_refunds, subscription_*, feature_flags, user_messages, support_*,
-- marketplace_leads.
-- =====================================================================

-- 1) Portão de ACESSO: trial vencido / cancelado / past_due vencido não escreve.
DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    -- operação do dia a dia
    'appointments','clients','services','professionals','service_categories',
    'client_photos','client_consents','client_groups','client_group_members',
    'barber_schedule_blocks','barber_waiting_list','barber_cancellation_policies',
    'barber_no_show_events','no_show_rules','appointment_reminders','automations',
    -- dinheiro operacional (não é billing do SaaS)
    'financial_ledger_entries','finance_categories','cash_movements','cash_register_sessions',
    'commissions','comandas','comanda_items',
    -- catálogo e estoque
    'products','stock_movements','suppliers','equipment','service_packages','client_packages',
    -- marketing e relacionamento
    'coupons','campaigns','whatsapp_campaigns','whatsapp_campaign_recipients',
    'whatsapp_templates','whatsapp_auto_replies','conversation_tags',
    'loyalty_accounts','loyalty_rewards','loyalty_redemptions','loyalty_transactions',
    'referrals','shop_news','shop_photos','shop_portfolio','nps_responses',
    'sofia_threads','sofia_actions'
  ]
  LOOP
    IF to_regclass('public.'||t) IS NULL THEN
      RAISE NOTICE 'tabela ausente, ignorada: %', t; CONTINUE;
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS dz23_write_gate ON public.%I', t);
    EXECUTE format(
      'CREATE POLICY dz23_write_gate ON public.%I AS RESTRICTIVE FOR ALL TO authenticated '
      || 'USING (true) WITH CHECK (public.dz23_can_write(shop_id))', t);
  END LOOP;
END
$do$;

-- 2) Portão de PLANO: a feature precisa estar no plano vigente.
DO $do$
DECLARE m record;
BEGIN
  FOR m IN
    SELECT * FROM (VALUES
      ('loyalty_accounts','fidelidade'), ('loyalty_rewards','fidelidade'),
      ('loyalty_redemptions','fidelidade'), ('loyalty_transactions','fidelidade'),
      ('commissions','comissoes'),
      ('service_packages','pacotes'), ('client_packages','pacotes'),
      ('coupons','cupons'),
      ('products','estoque'), ('stock_movements','estoque'), ('suppliers','estoque'),
      ('comandas','comandas'), ('comanda_items','comandas'),
      ('campaigns','marketing'), ('whatsapp_campaigns','marketing'),
      ('whatsapp_campaign_recipients','marketing'),
      ('automations','automacoes'),
      ('appointment_reminders','lembretes'),
      ('sofia_threads','sofia'), ('sofia_actions','sofia'),
      ('whatsapp_templates','whatsapp'), ('whatsapp_auto_replies','whatsapp')
    ) AS v(tbl, feat)
  LOOP
    IF to_regclass('public.'||m.tbl) IS NULL THEN
      RAISE NOTICE 'tabela ausente, ignorada: %', m.tbl; CONTINUE;
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS dz23_entitlement_gate ON public.%I', m.tbl);
    EXECUTE format(
      'CREATE POLICY dz23_entitlement_gate ON public.%I AS RESTRICTIVE FOR ALL TO authenticated '
      || 'USING (true) WITH CHECK (public.dz23_has_entitlement(shop_id, %L))', m.tbl, m.feat);
  END LOOP;
END
$do$;
