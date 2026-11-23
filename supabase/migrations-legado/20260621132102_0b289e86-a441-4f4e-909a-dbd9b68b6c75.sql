
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS whatsapp_instance_name text,
  ADD COLUMN IF NOT EXISTS whatsapp_status text NOT NULL DEFAULT 'disconnected'
    CHECK (whatsapp_status IN ('disconnected','connecting','connected'));

CREATE UNIQUE INDEX IF NOT EXISTS shops_whatsapp_instance_name_key
  ON public.shops (whatsapp_instance_name)
  WHERE whatsapp_instance_name IS NOT NULL;

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS reminder_24h_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS reminder_2h_sent_at  timestamptz;
