-- Desfaz a 20261124003160: as três funções do plano voltam a LANGUAGE sql, com os corpos de antes
-- (20261124000000 e 20261124001350). Nenhum dado muda; a resposta é a mesma, só mais lenta.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '180s';

CREATE OR REPLACE FUNCTION public.get_effective_plan(_shop_id uuid) RETURNS TABLE(plan text, source text, expires_at timestamp with time zone, is_override boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT * FROM (
    SELECT o.new_plan AS plan, o.source, o.expires_at, true AS is_override
    FROM public.subscription_overrides o
    WHERE o.shop_id = _shop_id
      AND o.active = true
      AND o.action <> 'cancel'
      AND (o.expires_at IS NULL OR o.expires_at > now())
    ORDER BY o.granted_at DESC
    LIMIT 1
  ) override
  UNION ALL
  SELECT s.plan, 'stripe'::text AS source, NULL::timestamptz AS expires_at, false AS is_override
  FROM public.shops s
  WHERE s.id = _shop_id
    AND NOT EXISTS (
      SELECT 1 FROM public.subscription_overrides o2
      WHERE o2.shop_id = _shop_id AND o2.active = true AND o2.action <> 'cancel'
        AND (o2.expires_at IS NULL OR o2.expires_at > now())
    )
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION private.brizu_plano_acesso(_shop_id uuid)
RETURNS TABLE(vertical text, tier text, status text, trial_ends_at timestamptz, in_trial boolean, access text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH s AS (
    SELECT sh.id, sh.business_type, sh.plan_status, sh.trial_ends_at, sh.plan_expires_at,
           public.dz23_vertical_for_business_type(sh.business_type) AS vertical
    FROM public.shops sh
    WHERE sh.id = _shop_id
  ),
  eff AS (
    SELECT effective.*
    FROM s
    CROSS JOIN LATERAL public.get_effective_plan(s.id) effective
    LIMIT 1
  ),
  cancel_override AS (
    SELECT true AS canceled
    FROM s
    JOIN public.subscription_overrides o ON o.shop_id = s.id
    WHERE o.active
      AND o.action = 'cancel'
      AND (o.expires_at IS NULL OR o.expires_at > now())
    LIMIT 1
  )
  SELECT
    s.vertical,
    lower(coalesce(eff.plan, 'free')) AS tier,
    CASE WHEN (SELECT canceled FROM cancel_override) THEN 'canceled'
         ELSE lower(coalesce(s.plan_status, 'active')) END AS status,
    s.trial_ends_at,
    (s.trial_ends_at IS NOT NULL AND s.trial_ends_at > now()) AS in_trial,
    CASE
      WHEN (SELECT canceled FROM cancel_override) THEN 'RESTRICTED'
      WHEN lower(coalesce(s.plan_status, 'active')) IN ('canceled', 'cancelled') THEN 'RESTRICTED'
      -- assinatura sem pagamento confirmado (Stripe unpaid/incomplete/paused):
      -- nem plano nem teste — antes caía no ramo do teste grátis
      WHEN lower(coalesce(s.plan_status, 'active')) IN ('unpaid', 'incomplete', 'paused') THEN 'RESTRICTED'
      -- pagamento atrasado: carência de 3 dias a partir do vencimento. Sem
      -- data de vencimento não há como contar a carência: restringe (o webhook
      -- da Stripe grava o início do atraso quando não vem o fim do período).
      -- (a renovação pode falhar antes do fim do período pago: até o vencimento
      -- o acesso é completo — nada pago é cortado)
      WHEN lower(coalesce(s.plan_status, 'active')) = 'past_due'
        THEN CASE WHEN s.plan_expires_at > now() THEN 'FULL'
                  WHEN s.plan_expires_at > now() - interval '3 days' THEN 'GRACE'
                  ELSE 'RESTRICTED' END
      WHEN lower(coalesce(eff.plan, 'free')) <> 'free'
           AND lower(coalesce(s.plan_status, 'active')) = 'active'
           AND (s.plan_expires_at IS NULL OR s.plan_expires_at > now())
        THEN 'FULL'
      -- plano pago vencido que a rotina ainda não marcou: a mesma carência
      WHEN lower(coalesce(eff.plan, 'free')) <> 'free'
           AND lower(coalesce(s.plan_status, 'active')) = 'active'
           AND s.plan_expires_at > now() - interval '3 days'
        THEN 'GRACE'
      WHEN s.trial_ends_at IS NOT NULL AND s.trial_ends_at > now() THEN 'TRIAL'
      ELSE 'RESTRICTED'
    END AS access
  FROM s
  LEFT JOIN eff ON true;
$$;

CREATE OR REPLACE FUNCTION private.brizu_recurso_liberado(_shop_id uuid, _feature text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce((
    SELECT e.included
    FROM private.brizu_plano_acesso(_shop_id) st
    JOIN public.plan_entitlements e
      ON e.vertical = st.vertical
     AND e.feature  = _feature
     AND e.tier     = CASE WHEN st.access = 'TRIAL' THEN 'trial' ELSE st.tier END
    WHERE st.access IN ('FULL', 'TRIAL')
       OR (st.access = 'GRACE' AND _feature <> 'link_agendamento')
    LIMIT 1
  ), false);
$$;

-- a regra não muda, mas a 20261124003150 pede: quem recria estas funções invalida a prontidão gravada
SELECT private.brizu_invalidar_prontidao();

COMMIT;
