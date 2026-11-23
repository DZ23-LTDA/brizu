-- Rollback Migration 217 (quest217-payments-core) — REHEARSAL ONLY.
BEGIN;
DROP POLICY IF EXISTS customer_payments_member_read ON public.customer_payments;
DROP POLICY IF EXISTS tenant_payment_accounts_member_read ON public.tenant_payment_accounts;
DROP TABLE IF EXISTS public.customer_payments CASCADE;
DROP TABLE IF EXISTS public.tenant_payment_accounts CASCADE;
COMMIT;
