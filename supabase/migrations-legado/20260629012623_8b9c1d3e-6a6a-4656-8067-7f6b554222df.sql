
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS whatsapp text,
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS neighborhood text,
  ADD COLUMN IF NOT EXISTS rating numeric(3,2);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='shops_rating_range_check') THEN
    ALTER TABLE public.shops ADD CONSTRAINT shops_rating_range_check
      CHECK (rating IS NULL OR (rating >= 0 AND rating <= 5));
  END IF;
END $$;

ALTER TABLE public.marketplace_imports
  ADD COLUMN IF NOT EXISTS updated_rows integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ignored_rows integer NOT NULL DEFAULT 0;
