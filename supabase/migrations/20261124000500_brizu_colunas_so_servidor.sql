-- =============================================================================
-- BRIZU — MAIS COLUNAS DE shops SÓ PELO SERVIDOR
--
-- A política "Shops: owner update" deixa a dona alterar qualquer coluna da própria
-- loja; o gatilho guard_shop_privileged_columns barra as privilegiadas. Revisão do
-- Codex (2026-11-23) apontou 8 que ficaram de fora, e foi CONFIRMADO no Supabase
-- local pela API REST com o login da dona: ela conseguia se dar ai_monthly_limit
-- 999999, ai_plan 'enterprise', cashback_pct 90, marcar fotos como aprovadas,
-- ligar SEO e trocar o provedor de WhatsApp. Vem da produção (não é regressão).
--
-- Nenhuma tela do app grava essas colunas pelo navegador: quem grava é o servidor
-- (service_role), que o gatilho libera. Mesma função, só com as 8 colunas a mais.
-- Fica de fora de propósito: slug (a dona edita o link em Ajustes),
-- bookings_enabled e marketplace_visible (a dona liga/desliga a agenda online).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.guard_shop_privileged_columns() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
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
