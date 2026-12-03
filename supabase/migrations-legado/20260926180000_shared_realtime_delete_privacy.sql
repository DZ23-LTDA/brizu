BEGIN;

-- Supabase Postgres Changes cannot filter DELETE events. Keeping the default
-- replica identity avoids publishing a full old row, while clients subscribe
-- only to tenant-filterable INSERT and UPDATE events.
ALTER TABLE public.appointments REPLICA IDENTITY DEFAULT;
ALTER TABLE public.barber_schedule_blocks REPLICA IDENTITY DEFAULT;
ALTER TABLE public.whatsapp_conversations REPLICA IDENTITY DEFAULT;
ALTER TABLE public.whatsapp_messages REPLICA IDENTITY DEFAULT;
ALTER TABLE public.whatsapp_message_logs REPLICA IDENTITY DEFAULT;

COMMIT;
