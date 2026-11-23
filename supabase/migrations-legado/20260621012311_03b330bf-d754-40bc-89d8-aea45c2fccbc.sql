
-- ============ WhatsApp Conversations ============
CREATE TABLE public.whatsapp_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  client_id UUID REFERENCES public.clients(id) ON DELETE SET NULL,
  phone TEXT NOT NULL,
  contact_name TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending','closed','archived')),
  assigned_to UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  last_message_at TIMESTAMPTZ DEFAULT now(),
  last_message_preview TEXT,
  unread_count INT NOT NULL DEFAULT 0,
  tags TEXT[] DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(shop_id, phone)
);
CREATE INDEX idx_wa_conv_shop ON public.whatsapp_conversations(shop_id, last_message_at DESC);
CREATE INDEX idx_wa_conv_status ON public.whatsapp_conversations(shop_id, status);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_conversations TO authenticated;
GRANT ALL ON public.whatsapp_conversations TO service_role;
ALTER TABLE public.whatsapp_conversations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "wa_conv_members_all" ON public.whatsapp_conversations
  FOR ALL USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

-- ============ WhatsApp Messages ============
CREATE TABLE public.whatsapp_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.whatsapp_conversations(id) ON DELETE CASCADE,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound')),
  body TEXT,
  media_url TEXT,
  media_type TEXT CHECK (media_type IN ('image','audio','video','document','sticker')),
  template_id UUID,
  status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('queued','sent','delivered','read','failed')),
  external_id TEXT,
  error TEXT,
  sent_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_wa_msg_conv ON public.whatsapp_messages(conversation_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_messages TO authenticated;
GRANT ALL ON public.whatsapp_messages TO service_role;
ALTER TABLE public.whatsapp_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY "wa_msg_members_all" ON public.whatsapp_messages
  FOR ALL USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

-- ============ WhatsApp Templates ============
CREATE TABLE public.whatsapp_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general' CHECK (category IN ('greeting','confirmation','reminder','no_show','marketing','general')),
  body TEXT NOT NULL,
  variables TEXT[] DEFAULT '{}',
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_wa_tpl_shop ON public.whatsapp_templates(shop_id, category);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_templates TO authenticated;
GRANT ALL ON public.whatsapp_templates TO service_role;
ALTER TABLE public.whatsapp_templates ENABLE ROW LEVEL SECURITY;
CREATE POLICY "wa_tpl_members_all" ON public.whatsapp_templates
  FOR ALL USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

-- ============ WhatsApp Auto-Replies ============
CREATE TABLE public.whatsapp_auto_replies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  trigger_keywords TEXT[] NOT NULL DEFAULT '{}',
  match_type TEXT NOT NULL DEFAULT 'contains' CHECK (match_type IN ('contains','exact','starts_with')),
  response_body TEXT NOT NULL,
  template_id UUID REFERENCES public.whatsapp_templates(id) ON DELETE SET NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  priority INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_wa_ar_shop ON public.whatsapp_auto_replies(shop_id, active, priority DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_auto_replies TO authenticated;
GRANT ALL ON public.whatsapp_auto_replies TO service_role;
ALTER TABLE public.whatsapp_auto_replies ENABLE ROW LEVEL SECURITY;
CREATE POLICY "wa_ar_members_all" ON public.whatsapp_auto_replies
  FOR ALL USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

-- Triggers updated_at
CREATE TRIGGER trg_wa_conv_updated BEFORE UPDATE ON public.whatsapp_conversations
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER trg_wa_tpl_updated BEFORE UPDATE ON public.whatsapp_templates
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER trg_wa_ar_updated BEFORE UPDATE ON public.whatsapp_auto_replies
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Trigger: bump conversation when a new message arrives
CREATE OR REPLACE FUNCTION public.bump_wa_conversation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.whatsapp_conversations
  SET last_message_at = NEW.created_at,
      last_message_preview = LEFT(COALESCE(NEW.body, '[mídia]'), 120),
      unread_count = CASE WHEN NEW.direction = 'inbound' THEN unread_count + 1 ELSE unread_count END,
      updated_at = now()
  WHERE id = NEW.conversation_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_wa_msg_bump AFTER INSERT ON public.whatsapp_messages
  FOR EACH ROW EXECUTE FUNCTION public.bump_wa_conversation();
