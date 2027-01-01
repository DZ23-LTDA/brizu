-- Origem do plano (Stripe, Pix/Woovi, manual) na gravação atômica do estado,
-- e override administrativo transacional (brizu_criar_override).
--
-- Por quê (riscos anotados no commit d4010f2): uma loja que trocou o cartão
-- (Stripe) pelo Pix e pagou podia ser rebaixada por um reenvio de falha da
-- assinatura antiga de cartão — a versão ordena só as consultas à Stripe, não
-- os gateways entre si.
--
-- Regra: cada gravação registra a origem (shops.plan_origem). Um REBAIXAMENTO
-- vindo de um gateway (_rebaixar_so_da_origem) só vale se o plano atual veio
-- desse mesmo gateway — ou se a loja já não está em dia (não ativa ou vencida).
-- Origem desconhecida (loja antiga sem registro) também é protegida.
-- ORDEM DO DEPLOY: esta migração antes do código (o código chama a nova assinatura).
-- Plano em dia pago por outro gateway fica intacto (nada é gravado:
-- gravado = false). Ativações e o ajuste manual não usam a restrição.
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS plan_origem text;

-- Origem e versão do plano são do SERVIDOR: a dona da loja não pode alterá-las
-- pela API (senão adulteraria a proteção entre gateways). Mesmo gatilho que já
-- protege plan/plan_status/plan_expires_at, com as duas colunas novas.
ALTER TABLE public.shops DROP CONSTRAINT IF EXISTS shops_plan_origem_valida;
ALTER TABLE public.shops ADD CONSTRAINT shops_plan_origem_valida
  CHECK (plan_origem IS NULL OR plan_origem IN ('stripe', 'woovi', 'manual'));

CREATE OR REPLACE FUNCTION public.guard_shop_privileged_columns() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  -- origem e versão do estado de cobrança: SÓ o servidor (nem super_admin pela
  -- API — o admin muda cobrança pela RPC auditada brizu_criar_override)
  IF (NEW.plan_origem IS DISTINCT FROM OLD.plan_origem
      OR NEW.plan_estado_versao IS DISTINCT FROM OLD.plan_estado_versao)
     AND coalesce(auth.role(), '') <> 'service_role'
     AND session_user NOT IN ('supabase_admin', 'postgres') THEN
    RAISE EXCEPTION 'forbidden: origem/versão do plano só pelo servidor'
      USING ERRCODE = '42501';
  END IF;

  -- servidor, sessão direta e super_admin seguem livres
  IF coalesce(auth.role(), '') = 'service_role'
     OR session_user IN ('supabase_admin', 'postgres')
     OR (auth.uid() IS NOT NULL AND public.has_role(auth.uid(), 'super_admin')) THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.owner_id IS DISTINCT FROM OLD.owner_id
     OR NEW.plan IS DISTINCT FROM OLD.plan
     OR NEW.plan_status IS DISTINCT FROM OLD.plan_status
     OR NEW.plan_cycle IS DISTINCT FROM OLD.plan_cycle
     OR NEW.plan_expires_at IS DISTINCT FROM OLD.plan_expires_at
     OR NEW.trial_ends_at IS DISTINCT FROM OLD.trial_ends_at
     OR NEW.marketplace_premium IS DISTINCT FROM OLD.marketplace_premium
     OR NEW.marketplace_premium_until IS DISTINCT FROM OLD.marketplace_premium_until
     OR NEW.rating IS DISTINCT FROM OLD.rating
     OR NEW.claim_status IS DISTINCT FROM OLD.claim_status
     OR NEW.claimed_at IS DISTINCT FROM OLD.claimed_at
     OR NEW.import_id IS DISTINCT FROM OLD.import_id
     OR NEW.source IS DISTINCT FROM OLD.source
     OR NEW.source_url IS DISTINCT FROM OLD.source_url
     OR NEW.source_platform IS DISTINCT FROM OLD.source_platform
     OR NEW.mp_preapproval_id IS DISTINCT FROM OLD.mp_preapproval_id
     -- Brizu (revisão do Codex, 2026-11-23): limites e marcas que só o servidor define
     OR NEW.ai_plan IS DISTINCT FROM OLD.ai_plan
     OR NEW.ai_monthly_limit IS DISTINCT FROM OLD.ai_monthly_limit
     OR NEW.cashback_pct IS DISTINCT FROM OLD.cashback_pct
     OR NEW.seo_indexable IS DISTINCT FROM OLD.seo_indexable
     OR NEW.has_real_photos IS DISTINCT FROM OLD.has_real_photos
     OR NEW.photo_status IS DISTINCT FROM OLD.photo_status
     OR NEW.needs_owner_review IS DISTINCT FROM OLD.needs_owner_review
     OR NEW.active_whatsapp_provider IS DISTINCT FROM OLD.active_whatsapp_provider
     -- Brizu (Codex, 2026-11-25): origem e versão do estado de cobrança
     OR NEW.plan_origem IS DISTINCT FROM OLD.plan_origem
     OR NEW.plan_estado_versao IS DISTINCT FROM OLD.plan_estado_versao
  THEN
    RAISE EXCEPTION 'forbidden: coluna privilegiada de shops só pode ser alterada pelo servidor'
      USING ERRCODE = '42501';
  END IF;

  -- vertical: livre durante o onboarding, travada depois que a loja está em operação
  IF NEW.business_type IS DISTINCT FROM OLD.business_type
     AND OLD.onboarding_completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'forbidden: a vertical da loja não pode ser trocada após o onboarding'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END
$$;

-- Lojas existentes: origem só quando há UMA evidência VIGENTE — assinatura Stripe
-- live em dia no espelho (active/trialing, período não vencido) OU um Pix pago
-- que ainda cobre hoje. Com as duas, a ordem real não
-- é provável (o espelho registra quando o evento chegou, não quando foi pago):
-- fica NULL, e origem desconhecida NÃO libera rebaixamento por nenhum gateway.
-- Ajuste manual ativo (override não expirado) prevalece: origem 'manual'.
UPDATE public.shops s SET plan_origem = 'manual'
 WHERE s.plan_origem IS NULL
   AND EXISTS (SELECT 1 FROM public.subscription_overrides o
                WHERE o.shop_id = s.id AND o.active
                  AND (o.expires_at IS NULL OR o.expires_at > now()));

WITH ultimo AS (
  SELECT s.id,
         (SELECT max(ss.updated_at) FROM public.stripe_subscriptions ss
           WHERE ss.shop_id = s.id AND ss.status IN ('active', 'trialing')
             AND ss.environment = 'live'
             -- em dia de fato (mesmo contrato do acesso): período não vencido
             AND (ss.current_period_end IS NULL OR ss.current_period_end > now())) AS stripe_em,
         (SELECT max(coalesce(pc.paid_at, pc.updated_at)) FROM public.pix_charges pc
           WHERE pc.shop_id = s.id AND pc.status = 'paid'
             -- só o Pix que ainda COBRE hoje (o pagamento + o ciclo do plano pago)
             -- ciclo desconhecido no plan_code: não é evidência (CASE dá NULL)
             AND coalesce(pc.paid_at, pc.updated_at) + CASE
                   WHEN pc.plan_code LIKE '%_yearly' THEN interval '366 days'
                   WHEN pc.plan_code LIKE '%_sixMonth' THEN interval '183 days'
                   WHEN pc.plan_code LIKE '%_monthly' THEN interval '31 days'
                   END > now()) AS pix_em
    FROM public.shops s
   WHERE s.plan_origem IS NULL
)
UPDATE public.shops s
   SET plan_origem = CASE WHEN u.pix_em IS NOT NULL THEN 'woovi' ELSE 'stripe' END
  FROM ultimo u
 WHERE u.id = s.id
   AND (u.stripe_em IS NULL) <> (u.pix_em IS NULL)
   -- Stripe só se NÃO houver Pix pago no último ano (mesmo com plan_code
   -- desconhecido): na dúvida fica NULL (protegido)
   AND (u.pix_em IS NOT NULL OR NOT EXISTS (
         SELECT 1 FROM public.pix_charges pc
          WHERE pc.shop_id = s.id AND pc.status = 'paid'
            AND coalesce(pc.paid_at, pc.updated_at) > now() - interval '366 days'));
COMMENT ON COLUMN public.shops.plan_origem IS
  'Gateway que gravou o estado atual do plano (stripe, woovi, manual). Ver brizu_gravar_estado_assinatura.';

-- Pix pago que ainda COBRE hoje (pagamento + ciclo do plano; ciclo
-- desconhecido não conta). Decisão do dono (2026-11-25): "Pix vale até acabar".
CREATE OR REPLACE FUNCTION public.brizu_pix_cobre_hoje(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.pix_charges pc
     WHERE pc.shop_id = _shop_id AND pc.status = 'paid'
       AND coalesce(pc.paid_at, pc.updated_at) + CASE
             WHEN pc.plan_code LIKE '%yearly' THEN interval '366 days'
             WHEN pc.plan_code LIKE '%sixMonth' THEN interval '183 days'
             WHEN pc.plan_code LIKE '%monthly' THEN interval '31 days'
           END > now()
  );
$fn$;
REVOKE ALL ON FUNCTION public.brizu_pix_cobre_hoje(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_pix_cobre_hoje(uuid) TO service_role;

DROP FUNCTION IF EXISTS public.brizu_gravar_estado_assinatura(uuid, text, text, text, timestamptz, timestamptz, text, timestamptz, timestamptz);
CREATE OR REPLACE FUNCTION public.brizu_gravar_estado_assinatura(
  _shop_id uuid,
  _status text,
  _plan text,
  _cycle text,
  _inicio_periodo timestamptz,
  _fim_periodo timestamptz,
  _esperado_status text DEFAULT NULL,
  _esperado_vencimento timestamptz DEFAULT NULL,
  _versao timestamptz DEFAULT NULL,
  _origem text DEFAULT NULL,
  _rebaixar_so_da_origem text DEFAULT NULL
)
RETURNS TABLE(gravado boolean, vencimento timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_venc timestamptz;
BEGIN
  IF _status NOT IN ('active', 'past_due', 'canceled', 'unpaid', 'trialing') THEN
    RAISE EXCEPTION 'brizu_gravar_estado_assinatura: status invalido';
  END IF;

  -- "Pix vale até acabar" (decisão do dono, 2026-11-25): enquanto um Pix pago
  -- cobre hoje, uma ATIVAÇÃO vinda da Stripe não troca plano, ciclo, situação
  -- nem origem — só pode estender o vencimento (nada pago é cortado e não fica
  -- buraco quando o Pix acabar). Quando o Pix vence, a próxima cobrança do
  -- cartão passa a valer normalmente.
  -- Só quando o Pix de fato ATIVOU o plano (origem woovi) e a loja está em dia:
  -- loja bloqueada/cancelada ou Pix pago que não ativou nada seguem o caminho
  -- normal (o pagamento no cartão vale).
  IF _origem = 'stripe' AND _status IN ('active', 'trialing')
     AND public.brizu_pix_cobre_hoje(_shop_id)
     AND EXISTS (SELECT 1 FROM public.shops x
                  -- Pix ou origem desconhecida (loja antiga ambígua) com Pix cobrindo hoje
                  WHERE x.id = _shop_id AND (x.plan_origem = 'woovi' OR x.plan_origem IS NULL)
                    AND x.plan_status IN ('active', 'trialing')
                    AND (x.plan_expires_at IS NULL OR x.plan_expires_at > now())) THEN
    UPDATE public.shops s
       -- vencimento nulo (sem prazo) continua nulo; senão só estende
       SET plan_expires_at = CASE WHEN s.plan_expires_at IS NULL THEN NULL
                                  ELSE greatest(s.plan_expires_at, coalesce(_fim_periodo, s.plan_expires_at)) END,
           plan_estado_versao = CASE WHEN _versao IS NULL THEN s.plan_estado_versao
                                     ELSE greatest(coalesce(s.plan_estado_versao, '-infinity'::timestamptz), _versao) END,
           updated_at = now()
     WHERE s.id = _shop_id
       AND (_versao IS NULL OR s.plan_estado_versao IS NULL OR s.plan_estado_versao <= _versao)
       AND (_esperado_status IS NULL OR s.plan_status IS NOT DISTINCT FROM _esperado_status)
       AND (_esperado_vencimento IS NULL OR s.plan_expires_at = _esperado_vencimento)
       -- revalida na própria escrita (a linha fica travada): segue Pix em dia
       AND (s.plan_origem = 'woovi' OR s.plan_origem IS NULL)
       AND s.plan_status IN ('active', 'trialing')
       AND (s.plan_expires_at IS NULL OR s.plan_expires_at > now())
    RETURNING s.plan_expires_at INTO v_venc;
    IF FOUND THEN
      RETURN QUERY SELECT true, v_venc;
      RETURN;
    END IF;
    -- a loja mudou entre a checagem e a escrita: segue o caminho normal abaixo
  END IF;

  UPDATE public.shops s
  SET plan = _plan,
      plan_status = _status,
      plan_cycle = _cycle,
      plan_expires_at = CASE
        WHEN _status = 'past_due' THEN
          -- least ignora NULL; o gravado só conta se já venceu. A fatura de
          -- renovação falha ~1 h ANTES do fim do período pago: o início do
          -- período novo (= fim do pago) ainda é futuro e vale como vencimento
          -- — nada é cortado antes do que foi pago.
          -- Sem início de período não pago (sem fatura em aberto): mantém o
          -- vencimento gravado; só sem nenhum, começa agora.
          CASE WHEN _inicio_periodo IS NULL THEN coalesce(s.plan_expires_at, now())
               ELSE least(
                 _inicio_periodo,
                 CASE WHEN s.plan_expires_at <= now() THEN s.plan_expires_at END
               )
          END
        -- ativação vinda de OUTRO gateway não encurta um vencimento já pago
        -- (ex.: Pix anual vigente e chega a renovação de um cartão mensal antigo)
        WHEN _status IN ('active', 'trialing')
             AND _origem IS DISTINCT FROM s.plan_origem
             AND s.plan_expires_at > now()
          THEN greatest(coalesce(_fim_periodo, s.plan_expires_at), s.plan_expires_at)
        ELSE coalesce(_fim_periodo, s.plan_expires_at)
      END,
      plan_estado_versao = CASE WHEN _versao IS NULL THEN s.plan_estado_versao
                                ELSE greatest(coalesce(s.plan_estado_versao, '-infinity'::timestamptz), _versao) END,
      plan_origem = coalesce(_origem, s.plan_origem),
      updated_at = now()
  WHERE s.id = _shop_id
    -- rebaixamento de um gateway não apaga plano em dia pago por OUTRO
    -- (origem desconhecida conta como "outro": nada pago é cortado por engano;
    --  ativo sem vencimento é em dia, como em private.brizu_plano_acesso)
    AND (_rebaixar_so_da_origem IS NULL
         OR s.plan_origem = _rebaixar_so_da_origem
         -- origem desconhecida e nenhum Pix cobrindo hoje: nada pago por outro
         -- gateway a proteger, o rebaixamento vale
         OR (s.plan_origem IS NULL AND NOT public.brizu_pix_cobre_hoje(_shop_id))
         -- em dia = ativo ou em teste (como em private.brizu_plano_acesso)
         OR s.plan_status NOT IN ('active', 'trialing')
         OR s.plan_status IS NULL
         OR s.plan_expires_at <= now())
    AND (_versao IS NULL OR s.plan_estado_versao IS NULL OR s.plan_estado_versao <= _versao)
    AND (_esperado_status IS NULL OR s.plan_status IS NOT DISTINCT FROM _esperado_status)
    AND (_esperado_vencimento IS NULL OR s.plan_expires_at = _esperado_vencimento)
  RETURNING s.plan_expires_at INTO v_venc;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY SELECT true, v_venc;
END;
$fn$;


REVOKE ALL ON FUNCTION public.brizu_gravar_estado_assinatura(uuid, text, text, text, timestamptz, timestamptz, text, timestamptz, timestamptz, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_gravar_estado_assinatura(uuid, text, text, text, timestamptz, timestamptz, text, timestamptz, timestamptz, text, text)
  TO service_role;

-- Override administrativo numa transação só: registro do override (o gatilho
-- trg_deactivate_prev_overrides desativa o anterior), estado da loja (mesma
-- gravação atômica de todos os caminhos) e auditoria. Ou tudo grava, ou nada —
-- não sobra override sem efeito nem loja alterada sem override.
DROP FUNCTION IF EXISTS public.brizu_criar_override(uuid, text, text, text, text, integer, timestamptz, uuid);
CREATE FUNCTION public.brizu_criar_override(
  _shop_id uuid,
  _new_plan text,
  _source text,
  _action text,
  _reason text,
  _amount_cents integer,
  _expires_at timestamptz,
  _granted_by uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_loja record;
  v_status text;
  v_id uuid;
  v_override jsonb;
  r record;
BEGIN
  SELECT plan, plan_cycle INTO v_loja FROM public.shops WHERE id = _shop_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'brizu_criar_override: loja inexistente';
  END IF;

  v_status := CASE
    WHEN _action IN ('block', 'cancel') THEN 'canceled'
    WHEN _action = 'trial' THEN 'trialing'
    ELSE 'active'
  END;

  INSERT INTO public.subscription_overrides
    (shop_id, old_plan, new_plan, source, action, reason, amount_cents, expires_at, granted_by, active)
  VALUES
    (_shop_id, v_loja.plan, _new_plan, _source, _action, _reason, coalesce(_amount_cents, 0),
     _expires_at, _granted_by, true)
  RETURNING id INTO v_id;

  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    _shop_id, v_status, _new_plan,
    -- ciclo atual da loja (nomes antigos normalizados; desconhecido fica como está)
    CASE WHEN v_loja.plan_cycle IN ('monthly', 'sixMonth', 'yearly') THEN v_loja.plan_cycle
         WHEN v_loja.plan_cycle IN ('annual', 'year') THEN 'yearly'
         WHEN v_loja.plan_cycle IN ('semiannual', 'six_month', 'sixmonth') THEN 'sixMonth'
         ELSE v_loja.plan_cycle END,
    _expires_at, _expires_at, NULL, NULL, NULL, 'manual', NULL);
  IF NOT r.gravado THEN
    RAISE EXCEPTION 'brizu_criar_override: estado da loja não gravado';
  END IF;

  INSERT INTO public.integration_logs (shop_id, provider, kind, event, status, payload)
  VALUES (_shop_id, 'manual', 'billing', 'subscription_state_changed',
          CASE WHEN v_status = 'active' THEN 'ok' ELSE 'warn' END,
          jsonb_build_object('status', v_status, 'plan', _new_plan, 'expiresAt', r.vencimento,
                             'source', 'override', 'overrideId', v_id, 'action', _action));
  -- devolve o override gravado: o chamador não precisa ler de novo depois do
  -- commit (uma leitura que falhasse faria o admin repetir e duplicar)
  SELECT to_jsonb(o) INTO v_override FROM public.subscription_overrides o WHERE o.id = v_id;
  RETURN v_override;
END;
$fn$;

REVOKE ALL ON FUNCTION public.brizu_criar_override(uuid, text, text, text, text, integer, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_criar_override(uuid, text, text, text, text, integer, timestamptz, uuid)
  TO service_role;
