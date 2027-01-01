-- Desfaz a 20261124003333. REABRE as falhas: suspender e ocultar deixam de valer contra a Stripe e contra a dona, e a
-- equipe volta a ler motivo, valor e autor da concessão. O app desta versão não suspende, não oculta nem revoga sem a
-- 003333: volte o app antes.
-- Recusa enquanto houver estabelecimento suspenso ou oculto, porque sem as colunas ele voltaria ao ar sem ninguém decidir.
-- Desfaça cada um pela plataforma, ou, para seguir assim mesmo, rode antes:
--   select public.brizu_devolver_ao_ar(id, 'suspensao') from public.shops where suspensa_em is not null;
--   select public.brizu_devolver_ao_ar(id, 'ocultacao') from public.shops where oculta_em is not null;
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

LOCK TABLE public.shops IN ACCESS EXCLUSIVE MODE;
DO $livre$
DECLARE
  v_suspensas bigint;
  v_ocultas bigint;
BEGIN
  SELECT count(suspensa_em), count(oculta_em) INTO v_suspensas, v_ocultas FROM public.shops;
  IF v_suspensas + v_ocultas > 0 THEN
    RAISE EXCEPTION 'rollback recusado: % estabelecimento(s) suspenso(s) e % oculto(s) pela plataforma', v_suspensas, v_ocultas
      USING HINT = 'Liste com: select id, name, suspensa_em, oculta_em from public.shops '
                   'where suspensa_em is not null or oculta_em is not null; e devolva cada um antes.';
  END IF;
END $livre$;

DROP TRIGGER zz_vitrine_da_dona ON public.shops;
DROP TRIGGER zz_vitrine_fora_do_ar ON public.shops;
DROP FUNCTION private.brizu_vitrine_fora_do_ar();
DROP FUNCTION public.brizu_tirar_do_ar(uuid, text, text);
DROP FUNCTION public.brizu_devolver_ao_ar(uuid, text);
DROP FUNCTION public.brizu_fora_do_ar(uuid);
DROP FUNCTION public.brizu_revogar_override(uuid, text, uuid, text[], text, text, text, text, text);
DROP TABLE private.brizu_fora_do_ar;

CREATE OR REPLACE FUNCTION private.brizu_plano_acesso(_shop_id uuid)
RETURNS TABLE(vertical text, tier text, status text, trial_ends_at timestamptz, in_trial boolean, access text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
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
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_prontidao_apos_mudar_loja()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  PERFORM private.brizu_recalcular_prontidao(ARRAY(
    SELECT n.id
      FROM nova AS n
      JOIN velha AS v ON v.id = n.id
     WHERE (n.name, n.slug, n.address, n.city, n.plan, n.plan_status, n.plan_expires_at, n.trial_ends_at,
            n.bookings_enabled, n.marketplace_visible, n.business_type)
           IS DISTINCT FROM
           (v.name, v.slug, v.address, v.city, v.plan, v.plan_status, v.plan_expires_at, v.trial_ends_at,
            v.bookings_enabled, v.marketplace_visible, v.business_type)));
  RETURN NULL;
END;
$$;

ALTER TABLE public.shops DROP COLUMN suspensa_em, DROP COLUMN oculta_em;
SELECT private.brizu_invalidar_prontidao();

CREATE POLICY "shop members read own active override" ON public.subscription_overrides FOR SELECT TO authenticated USING (((active = true) AND public.is_shop_member(shop_id, auth.uid())));
CREATE POLICY "super_admin inserts overrides" ON public.subscription_overrides FOR INSERT TO authenticated WITH CHECK ((public.has_role(auth.uid(), 'super_admin'::public.app_role) AND (granted_by = auth.uid())));
CREATE POLICY "super_admin reads overrides" ON public.subscription_overrides FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'super_admin'::public.app_role));
CREATE POLICY "super_admin updates overrides" ON public.subscription_overrides FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'super_admin'::public.app_role)) WITH CHECK (public.has_role(auth.uid(), 'super_admin'::public.app_role));
GRANT SELECT, INSERT, DELETE, UPDATE ON TABLE public.subscription_overrides TO authenticated;

COMMIT;
