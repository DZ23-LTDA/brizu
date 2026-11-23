
CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE OR REPLACE FUNCTION public.auto_resume_sofia_conversations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _resumed integer;
BEGIN
  WITH updated AS (
    UPDATE public.whatsapp_conversations
       SET ai_paused_until = NULL,
           pipeline_status = 'bot_active',
           human_requested = false,
           assigned_to = NULL,
           updated_at = now()
     WHERE status <> 'closed'
       AND ai_paused_until IS NOT NULL
       AND ai_paused_until <= now()
    RETURNING 1
  )
  SELECT COUNT(*) INTO _resumed FROM updated;
  RETURN COALESCE(_resumed, 0);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.auto_resume_sofia_conversations() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'sofia-auto-resume') THEN
    PERFORM cron.unschedule('sofia-auto-resume');
  END IF;
  PERFORM cron.schedule(
    'sofia-auto-resume',
    '* * * * *',
    $cron$ SELECT public.auto_resume_sofia_conversations(); $cron$
  );
END
$$;
