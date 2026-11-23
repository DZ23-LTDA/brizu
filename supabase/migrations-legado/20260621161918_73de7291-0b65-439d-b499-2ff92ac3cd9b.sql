
-- 1) Columns
ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS human_requested boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS human_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS pipeline_status text NOT NULL DEFAULT 'bot_active'
    CHECK (pipeline_status IN ('bot_active','human_active','waiting_customer','closed'));

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS ai_resume_minutes int NOT NULL DEFAULT 30
    CHECK (ai_resume_minutes IN (15,30,60,120));

CREATE INDEX IF NOT EXISTS idx_wa_conv_human_req
  ON public.whatsapp_conversations(shop_id) WHERE human_requested = true;

-- 2) Handoff detector trigger on inbound messages
CREATE OR REPLACE FUNCTION public.detect_human_handoff()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _txt text;
BEGIN
  IF NEW.direction <> 'inbound' OR NEW.body IS NULL THEN
    RETURN NEW;
  END IF;
  _txt := lower(NEW.body);
  IF _txt ~ '(falar.*(humano|atendente|pessoa|responsavel|respons[áa]vel))'
     OR _txt ~ '(quero.*(humano|atendente))'
     OR _txt ~ '(me.*(transfir|transfer).*(humano|atendente|pessoa))'
     OR _txt ~ '(atendimento.*humano)'
     OR _txt = 'humano' OR _txt = 'atendente' THEN
    UPDATE public.whatsapp_conversations
       SET human_requested = true,
           human_requested_at = COALESCE(human_requested_at, now()),
           ai_paused_until = GREATEST(COALESCE(ai_paused_until, now()), now() + interval '120 minutes'),
           priority = CASE WHEN priority IN ('critico','alto') THEN priority ELSE 'alto' END,
           pipeline_status = CASE WHEN pipeline_status = 'closed' THEN pipeline_status ELSE 'waiting_customer' END,
           updated_at = now()
     WHERE id = NEW.conversation_id;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.detect_human_handoff() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_detect_human_handoff ON public.whatsapp_messages;
CREATE TRIGGER trg_detect_human_handoff
AFTER INSERT ON public.whatsapp_messages
FOR EACH ROW EXECUTE FUNCTION public.detect_human_handoff();

-- 3) RPCs: assume / release
CREATE OR REPLACE FUNCTION public.assume_conversation(_conversation_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE _uid uuid := auth.uid(); _shop uuid;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT shop_id INTO _shop FROM public.whatsapp_conversations WHERE id = _conversation_id;
  IF _shop IS NULL THEN RAISE EXCEPTION 'conversation not found'; END IF;
  IF NOT public.is_shop_member(_shop, _uid) THEN RAISE EXCEPTION 'forbidden'; END IF;

  UPDATE public.whatsapp_conversations
     SET assigned_to = _uid,
         pipeline_status = 'human_active',
         human_requested = false,
         ai_paused_until = GREATEST(COALESCE(ai_paused_until, now()), now() + interval '120 minutes'),
         updated_at = now()
   WHERE id = _conversation_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_conversation(_conversation_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE _uid uuid := auth.uid(); _shop uuid;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT shop_id INTO _shop FROM public.whatsapp_conversations WHERE id = _conversation_id;
  IF _shop IS NULL THEN RAISE EXCEPTION 'conversation not found'; END IF;
  IF NOT public.is_shop_member(_shop, _uid) THEN RAISE EXCEPTION 'forbidden'; END IF;

  UPDATE public.whatsapp_conversations
     SET assigned_to = NULL,
         pipeline_status = 'bot_active',
         ai_paused_until = NULL,
         updated_at = now()
   WHERE id = _conversation_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.assume_conversation(uuid)  FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.release_conversation(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.assume_conversation(uuid)  TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.release_conversation(uuid) TO authenticated, service_role;
