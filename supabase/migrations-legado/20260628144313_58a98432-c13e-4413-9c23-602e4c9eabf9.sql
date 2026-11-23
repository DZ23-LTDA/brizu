-- FASE 133: Performance indexes derived from pg_stat_statements top offenders.
-- Idempotent: CREATE INDEX IF NOT EXISTS.

-- 1) loyalty_transactions: shop-scoped reports (financial dashboards, loyalty ledger by shop).
CREATE INDEX IF NOT EXISTS idx_loyalty_tx_shop_created
  ON public.loyalty_transactions (shop_id, created_at DESC);

-- 2) whatsapp_conversations: unread badge query
--    WHERE shop_id = ? AND unread_count > 0 AND status <> 'closed'
--    Partial index keeps it tiny and lets the count(*) plan use an index-only scan.
CREATE INDEX IF NOT EXISTS idx_wa_conv_shop_unread
  ON public.whatsapp_conversations (shop_id)
  WHERE unread_count > 0 AND status <> 'closed';