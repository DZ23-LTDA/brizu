ALTER TABLE public.professional_calendar_tokens 
ADD COLUMN IF NOT EXISTS gcal_resource_id TEXT,
ADD COLUMN IF NOT EXISTS gcal_channel_id TEXT,
ADD COLUMN IF NOT EXISTS gcal_expiration TIMESTAMPTZ;

-- Grant access to service_role since these are used in server functions
GRANT ALL ON public.professional_calendar_tokens TO service_role;
GRANT SELECT ON public.professional_calendar_tokens TO authenticated;
