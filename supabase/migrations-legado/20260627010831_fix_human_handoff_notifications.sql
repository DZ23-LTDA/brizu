-- Fix handoff detector so it does not depend on the optional unaccent extension at runtime
-- and make handoff platform notifications visible to members of the source shop.

CREATE OR REPLACE FUNCTION public.detect_human_handoff()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _txt text;
  _conv record;
  _who text;
BEGIN
  IF NEW.direction <> 'inbound' OR NEW.body IS NULL THEN
    RETURN NEW;
  END IF;

  _txt := lower(translate(
    COALESCE(NEW.body, ''),
    'áàãâäéèêëíìîïóòõôöúùûüçÁÀÃÂÄÉÈÊËÍÌÎÏÓÒÕÔÖÚÙÛÜÇ',
    'aaaaaeeeeiiiiooooouuuucAAAAAEEEEIIIIOOOOOUUUUC'
  ));

  IF _txt ~ '(falar|fala|chama|chamar|quero|preciso|passa|passar|transferir|transfere|atendimento|suporte).*(humano|atendente|pessoa|responsavel|gerente|dono)'
     OR _txt ~ '(humano|atendente|gerente|responsavel)'
     OR _txt = 'suporte' THEN
    UPDATE public.whatsapp_conversations
       SET human_requested = true,
           human_requested_at = COALESCE(human_requested_at, now()),
           ai_paused_until = GREATEST(COALESCE(ai_paused_until, now()), now() + interval '120 minutes'),
           priority = CASE WHEN priority IN ('critico','alto') THEN priority ELSE 'alto' END,
           pipeline_status = CASE WHEN pipeline_status = 'closed' THEN pipeline_status ELSE 'waiting_customer' END,
           updated_at = now()
     WHERE id = NEW.conversation_id
     RETURNING id, shop_id, phone, contact_name, last_message_preview INTO _conv;

    IF _conv.id IS NOT NULL THEN
      _who := COALESCE(NULLIF(_conv.contact_name, ''), _conv.phone, 'Cliente');

      IF NOT EXISTS (
        SELECT 1
          FROM public.platform_notifications pn
         WHERE pn.kind = 'whatsapp.human_handoff'
           AND pn.source_shop_id = _conv.shop_id
           AND pn.metadata->>'conversation_id' = _conv.id::text
           AND pn.created_at > now() - interval '10 minutes'
      ) THEN
        INSERT INTO public.platform_notifications(kind, severity, title, message, source_shop_id, metadata)
        VALUES (
          'whatsapp.human_handoff',
          'warning',
          'Cliente pediu atendente humano',
          _who || ' pediu para falar com um atendente no WhatsApp.',
          _conv.shop_id,
          jsonb_build_object(
            'conversation_id', _conv.id,
            'phone', _conv.phone,
            'contact_name', _conv.contact_name,
            'preview', COALESCE(NEW.body, _conv.last_message_preview)
          )
        );
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.detect_human_handoff() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.detect_human_handoff() TO service_role;

DROP POLICY IF EXISTS "shop members read source platform notifications" ON public.platform_notifications;
CREATE POLICY "shop members read source platform notifications" ON public.platform_notifications
  FOR SELECT TO authenticated
  USING (source_shop_id IS NOT NULL AND public.is_shop_member(source_shop_id, auth.uid()));

DROP POLICY IF EXISTS "shop members update source platform notifications" ON public.platform_notifications;
CREATE POLICY "shop members update source platform notifications" ON public.platform_notifications
  FOR UPDATE TO authenticated
  USING (source_shop_id IS NOT NULL AND public.is_shop_member(source_shop_id, auth.uid()))
  WITH CHECK (source_shop_id IS NOT NULL AND public.is_shop_member(source_shop_id, auth.uid()));
