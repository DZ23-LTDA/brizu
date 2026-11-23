ALTER TABLE public.shop_photos ALTER COLUMN url DROP NOT NULL;
ALTER TABLE public.shop_photos
  ADD CONSTRAINT shop_photos_url_or_path
  CHECK (url IS NOT NULL OR storage_path IS NOT NULL);