-- ============================================================
-- Migration 217 — QUEST: Payments Core (Stripe Connect / Woovi Subaccount)
-- Somente schema ADICIONAL. Não altera objetos de 1–216.
-- Alvo: contratos PAYMENTS de src/lib/contracts/payments-core.contract.ts
--       (7 endpoints do frontend congelado ad517db7).
-- Separação explícita (§7 da missão): SaaS billing (216: subscriptions,
-- pix_charges) NUNCA se mistura com recebimentos de cliente final.
-- ============================================================

-- ------------------------------------------------------------
-- 1) Conta de recebimento por tenant (1 linha por shop)
--    Stripe Connect connected account + Woovi subaccount.
--    O backend é autoridade de conta destino/fee/moeda/valor (§4/§6).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tenant_payment_accounts (
  shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  stripe_connected_account_id text UNIQUE,
  stripe_status text NOT NULL DEFAULT 'NOT_CONNECTED'
    CHECK (stripe_status IN ('NOT_CONNECTED','ONBOARDING_PENDING','REQUIREMENTS_DUE','UNDER_REVIEW','ACTIVE','RESTRICTED','DISABLED')),
  stripe_onboarding_returned boolean NOT NULL DEFAULT false,
  stripe_details_submitted_at timestamptz,
  woovi_subaccount_id text UNIQUE,
  woovi_status text NOT NULL DEFAULT 'NOT_CONFIGURED'
    CHECK (woovi_status IN ('NOT_CONFIGURED','CREATING','PENDING','ACTIVE','ERROR','DISABLED')),
  card_enabled boolean NOT NULL DEFAULT true,
  pix_enabled boolean NOT NULL DEFAULT true,
  pay_at_venue_enabled boolean NOT NULL DEFAULT false,
  policy_type text NOT NULL DEFAULT 'NONE' CHECK (policy_type IN ('NONE','FULL','DEPOSIT')),
  deposit_type text CHECK (deposit_type IN ('PERCENTAGE','FIXED')),
  deposit_value numeric(12,2),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_payment_accounts_deposit_consistency
    CHECK (policy_type <> 'DEPOSIT' OR (deposit_type IS NOT NULL AND deposit_value IS NOT NULL AND deposit_value > 0))
);

-- ------------------------------------------------------------
-- 2) Recebimentos de CLIENTE FINAL (serviço da barbearia).
--    Nunca confundir com pix_charges (assinatura SaaS do tenant).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.customer_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  appointment_id uuid,
  client_id uuid,
  customer_name text NOT NULL DEFAULT '',
  service_name text NOT NULL DEFAULT '',
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  deposit_amount_cents integer CHECK (deposit_amount_cents >= 0),
  method text NOT NULL CHECK (method IN ('CARD','PIX','LOCAL')),
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING','PROCESSING','PAID','FAILED','EXPIRED','CANCELLED','REFUNDED','PARTIALLY_REFUNDED','CHARGEBACK')),
  provider text NOT NULL CHECK (provider IN ('STRIPE','WOOVI','LOCAL')),
  provider_payment_id text,
  platform_fee_cents integer NOT NULL DEFAULT 0 CHECK (platform_fee_cents >= 0),
  currency text NOT NULL DEFAULT 'BRL',
  refunded_cents integer NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_payments_refund_bound CHECK (refunded_cents <= amount_cents)
);
CREATE INDEX IF NOT EXISTS customer_payments_shop_window_idx
  ON public.customer_payments (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS customer_payments_provider_ref_idx
  ON public.customer_payments (provider, provider_payment_id);

-- ------------------------------------------------------------
-- 3) RLS: deny-all; leitura apenas para membros do próprio tenant.
--    Escrita permanece exclusiva do backend (service_role).
-- ------------------------------------------------------------
ALTER TABLE public.tenant_payment_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_payments ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY tenant_payment_accounts_member_read ON public.tenant_payment_accounts
    FOR SELECT TO authenticated
    USING (public.is_shop_member(shop_id, auth.uid()));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY customer_payments_member_read ON public.customer_payments
    FOR SELECT TO authenticated
    USING (public.is_shop_member(shop_id, auth.uid()));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
