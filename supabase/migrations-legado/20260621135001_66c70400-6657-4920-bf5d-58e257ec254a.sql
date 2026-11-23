-- Realtime para inbox WhatsApp
ALTER PUBLICATION supabase_realtime ADD TABLE public.whatsapp_messages;
ALTER PUBLICATION supabase_realtime ADD TABLE public.whatsapp_conversations;

-- Dedupe de mensagens vindas do webhook Evolution (key.id)
CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_msg_external_unique
  ON public.whatsapp_messages (conversation_id, external_id)
  WHERE external_id IS NOT NULL;