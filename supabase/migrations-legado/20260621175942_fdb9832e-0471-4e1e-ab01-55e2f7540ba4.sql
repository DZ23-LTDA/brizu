CREATE OR REPLACE FUNCTION public.bump_wa_conversation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE _preview text;
BEGIN
  _preview := COALESCE(NEW.body, '[mídia]');
  -- remove prefixo de transcrição de áudio "🎙️ " do preview
  _preview := regexp_replace(_preview, '^\s*🎙️\s*', '');
  IF length(_preview) = 0 THEN _preview := '[áudio]'; END IF;

  UPDATE public.whatsapp_conversations
  SET last_message_at = NEW.created_at,
      last_message_preview = LEFT(_preview, 120),
      unread_count = CASE WHEN NEW.direction = 'inbound' THEN unread_count + 1 ELSE unread_count END,
      updated_at = now()
  WHERE id = NEW.conversation_id;
  RETURN NEW;
END;
$function$;