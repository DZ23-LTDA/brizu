CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_messages_shop_external_uniq
  ON public.whatsapp_messages (shop_id, external_id)
  WHERE external_id IS NOT NULL;

DO $$
BEGIN
  BEGIN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.whatsapp_messages';
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
  BEGIN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.whatsapp_conversations';
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
END $$;