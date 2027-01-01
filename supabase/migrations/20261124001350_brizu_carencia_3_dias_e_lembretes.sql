-- Carência de 3 dias por atraso de pagamento + lembretes de cobrança.
--
-- Decisão do dono (2026-11-25): "carência de 3 dias caso haja atraso, com
-- lembretes 2 dias antes e 3 dias depois". Junto com a decisão anterior
-- ("pausar online"): na carência a equipe continua usando a agenda no painel,
-- mas o agendamento ONLINE fica pausado; passou a carência, a loja vira Vitrine.
--
-- 1) Acesso (private.brizu_plano_acesso, usado por dz23_plan_state):
--    plano pago vencido há até 3 dias — esteja ainda 'active' (a rotina não
--    marcou) ou já 'past_due' — é GRACE; depois disso, RESTRICTED. Antes eram 7
--    dias e só para past_due (o vencido ainda 'active' caía direto em RESTRICTED).
-- 2) Recurso (private.brizu_recurso_liberado): na carência tudo continua
--    menos 'link_agendamento' (agendamento online pausado).
-- 3) brizu_lembretes_cobranca: um registro por loja, lembrete e vencimento —
--    cada lembrete sai uma vez só (a rotina diária grava antes de enviar).
-- 4) Agendamento diário da rotina de cobrança (/api/public/hooks/billing-reconcile):
--    registra o atraso após a carência e manda os lembretes. Repetível, como as
--    outras rotinas; passo obrigatório do deploy.

-- 1) acesso com carência de 3 dias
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

-- 2) na carência, agendamento online pausado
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

-- 3) lembretes enviados (um por loja, tipo e vencimento)
CREATE TABLE IF NOT EXISTS public.brizu_lembretes_cobranca (
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN (
    'vence_em_2_dias', 'atrasado_dia_1', 'atrasado_dia_2', 'atrasado_dia_3'
  )),
  vencimento timestamptz NOT NULL,
  -- reserva: gravada antes do envio; entregue = algum canal confirmou. Reserva
  -- não entregue há mais de 15 minutos é retomada (o processo pode ter caído
  -- entre o envio e a gravação): no pior caso o dono recebe um repetido, nunca
  -- fica sem o lembrete.
  reservado_em timestamptz NOT NULL DEFAULT now(),
  entregue boolean NOT NULL DEFAULT false,
  entregue_em timestamptz,
  canais text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (shop_id, tipo, vencimento)
);
COMMENT ON TABLE public.brizu_lembretes_cobranca IS
  'Lembretes de cobrança já enviados ao dono (2 dias antes e 1º, 2º e 3º dia de atraso). Só o servidor lê e grava.';
ALTER TABLE public.brizu_lembretes_cobranca ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.brizu_lembretes_cobranca FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.brizu_lembretes_cobranca TO service_role;

-- 4) rotina de cobrança às 09:00 e 10:00 de Brasília (12:00 e 13:00 UTC). A
--    segunda execução retoma lembrete cuja reserva ficou pendente (processo
--    caiu no meio); Pix e atraso são repetíveis sem efeito duplicado.
CREATE OR REPLACE FUNCTION public.brizu_agendar_rotina_cobranca()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL')
  THEN
    RAISE WARNING 'brizu_agendar_rotina_cobranca: pg_cron/pg_net ou segredos do Vault ausentes; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-rotina-cobranca') THEN
    PERFORM cron.unschedule('brizu-rotina-cobranca');
  END IF;

  PERFORM cron.schedule(
    'brizu-rotina-cobranca',
    '0 12,13 * * *',
    $job$
      SELECT net.http_post(
        url := rtrim((
          SELECT decrypted_secret FROM vault.decrypted_secrets
          WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1
        ), '/') || '/api/public/hooks/billing-reconcile',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (
            SELECT decrypted_secret FROM vault.decrypted_secrets
            WHERE name = 'CRON_SECRET' LIMIT 1
          )
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 300000
      );
    $job$
  );
  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.brizu_agendar_rotina_cobranca() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_rotina_cobranca() TO service_role;

DO $$
BEGIN
  IF NOT public.brizu_agendar_rotina_cobranca() THEN
    RAISE WARNING 'brizu_carencia_3_dias: rotina de cobrança NAO agendada ainda; passo obrigatorio do deploy';
  END IF;
END $$;
