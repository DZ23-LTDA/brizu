DROP INDEX IF EXISTS public.whatsapp_messages_shop_external_uniq;
ALTER TABLE public.whatsapp_messages
  DROP CONSTRAINT IF EXISTS whatsapp_messages_shop_external_uniq;
ALTER TABLE public.whatsapp_messages
  ADD CONSTRAINT whatsapp_messages_shop_external_uniq
  UNIQUE (shop_id, external_id);