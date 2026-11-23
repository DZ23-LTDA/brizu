-- =====================================================================
-- REVERSÃO DA REGRESSÃO COMERCIAL — gating de features por tier
--
-- ERRO QUE ESTA MIGRATION DESFAZ (meu, na migration 20260827080000):
-- li as listas de bullets dos cards de /planos ("Tudo do plano Starter",
-- "não incluído: IA Sofia"...) como se fossem a regra comercial, montei uma
-- matriz de 29 features x 8 tiers e passei a APLICÁ-LA por RLS em 22 tabelas.
--
-- O MODELO REAL, reconstruído da evidência que já existia:
--   * catálogo em src/data/stripe-catalog.ts vem do snapshot de 2026-08-18
--     (commit 5672f96), MUITO antes desta auditoria;
--   * os PRODUTOS no Stripe (leitura, sem escrita) se chamam
--       prod_V66VVpYLHqrQpz "1 Profissional-beauty"
--       prod_V672BOkgRtUumU "2 a 5 Profissionais-beauty"
--       prod_V674d2To55hpNj "6 a 15 Profissionais-beauty"
--       prod_V677GeTYzDsJTW "+15 Profissionais-beauty"
--     — nenhum deles tem metadata de feature. O diferenciador é CAPACIDADE.
--   * os preços no Stripe batem exatamente com o catálogo do código
--     (89,90 / 458,52 / 755,16 · 129,90 / 662,52 / 1.091,16 · 189,90 / 968,46 /
--      1.595,16 · 259,90 / 1.325,46 / 2.183,16), todos ativos.
--
-- Logo: PLAN != FEATURE_TIER. Todo plano PAGO dá acesso às funcionalidades;
-- o que muda entre planos é a quantidade de profissionais contratada.
--
-- O QUE ESTA MIGRATION FAZ
--   1. remove as 22 policies `dz23_entitlement_gate` (categoria G);
--   2. reescreve `plan_entitlements`: todo tier PAGO inclui TODAS as features;
--   3. mantém `profissionais_limite` com a capacidade dos produtos Stripe.
--
-- O QUE ESTA MIGRATION **NÃO** TOCA (hardening válido, comprovado)
--   * 47 policies `dz23_write_gate` — trial vencido/cancelado entra em modo de
--     leitura. Isso NÃO é regra de feature: é a promessa que /planos já fazia
--     antes da auditoria ("Sua conta entra em modo de leitura… Seus dados nunca
--     são excluídos"), e é segurança de assinatura (C/D).
--   * `dz23_professional_limit` — capacidade contratada (F), que é exatamente o
--     diferenciador real dos produtos Stripe.
--   * guarda de colunas privilegiadas de shops, authz de reembolso, guarda morta
--     de SECDEF, identidade no resgate de pré-cadastro, funções de DR.
-- =====================================================================

-- 1) Remove o gating de feature por tier.
DO $do$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_policies
            WHERE schemaname='public' AND policyname='dz23_entitlement_gate'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS dz23_entitlement_gate ON public.%I', t);
    RAISE NOTICE 'portão de feature removido: %', t;
  END LOOP;
END
$do$;

-- 2) Catálogo passa a refletir o modelo real: plano pago = todas as features.
--    A tabela continua existindo (o app lê para exibir estado), mas deixa de
--    codificar uma escada de features que o negócio não tem.
UPDATE public.plan_entitlements
   SET included = true,
       promise_ref = 'modelo real: plano pago dá acesso às funcionalidades; o que varia é a capacidade de profissionais (nomes dos produtos Stripe)'
 WHERE feature <> 'profissionais_limite'
   AND tier IN ('trial','starter','pro','premium','enterprise','growth','business');

-- 'free' não é plano vendido: segue sem direitos (opera pelo trial).
UPDATE public.plan_entitlements
   SET included = false,
       promise_ref = 'free não é plano vendido no catálogo Stripe'
 WHERE feature <> 'profissionais_limite' AND tier = 'free';

-- 3) Capacidade contratada — a ÚNICA diferença entre os planos pagos.
--    Números vindos dos nomes dos produtos no Stripe.
UPDATE public.plan_entitlements SET
  limit_value = CASE tier
    WHEN 'starter'    THEN 1     -- "1 Profissional"
    WHEN 'pro'        THEN 5     -- "2 a 5 Profissionais"
    WHEN 'growth'     THEN 5
    WHEN 'premium'    THEN 15    -- "6 a 15 Profissionais"
    WHEN 'business'   THEN 15
    WHEN 'enterprise' THEN NULL  -- "+15 Profissionais"
    WHEN 'trial'      THEN NULL
    ELSE limit_value END,
  included = (tier <> 'free'),
  promise_ref = 'capacidade do produto Stripe correspondente (1 / 2 a 5 / 6 a 15 / +15 Profissionais)'
 WHERE feature = 'profissionais_limite';

COMMENT ON TABLE public.plan_entitlements IS
  'Direitos por plano. O modelo comercial do DZ23 diferencia planos por CAPACIDADE de profissionais; todo plano pago dá acesso às funcionalidades. Não usar esta tabela para reintroduzir escada de features sem decisão do proprietário.';
