
ALTER TABLE public.whatsapp_messages
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.whatsapp_message_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.whatsapp_conversations(id) ON DELETE CASCADE,
  message_id UUID REFERENCES public.whatsapp_messages(id) ON DELETE SET NULL,
  external_id TEXT,
  kind TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info',
  source TEXT NOT NULL DEFAULT 'server_fn',
  payload JSONB,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT ON public.whatsapp_message_logs TO authenticated;
GRANT ALL ON public.whatsapp_message_logs TO service_role;

ALTER TABLE public.whatsapp_message_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "shop members read wa logs"
  ON public.whatsapp_message_logs FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));

CREATE INDEX IF NOT EXISTS whatsapp_message_logs_conv_idx
  ON public.whatsapp_message_logs (conversation_id, created_at DESC);

ALTER PUBLICATION supabase_realtime ADD TABLE public.whatsapp_message_logs;
