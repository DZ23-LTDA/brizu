BEGIN;

-- Contract for future uploads. It leaves existing objects untouched: lowering a
-- bucket limit must never imply deletion, rewrite, or public exposure.
DO $limits$
DECLARE
  expected_count integer := 4;
BEGIN
  IF (
    SELECT count(*)
    FROM storage.buckets
    WHERE id IN ('shop-assets', 'catalog-media', 'before-after', 'blog-covers')
  ) <> expected_count THEN
    RAISE EXCEPTION 'required Barber image buckets are missing';
  END IF;

  UPDATE storage.buckets
     SET file_size_limit = CASE id
       WHEN 'shop-assets' THEN 2097152::bigint
       WHEN 'catalog-media' THEN 3145728::bigint
       WHEN 'before-after' THEN 3145728::bigint
       WHEN 'blog-covers' THEN 3145728::bigint
       ELSE file_size_limit
     END
   WHERE id IN ('shop-assets', 'catalog-media', 'before-after', 'blog-covers');

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('shop-assets', 2097152::bigint),
      ('catalog-media', 3145728::bigint),
      ('before-after', 3145728::bigint),
      ('blog-covers', 3145728::bigint)
    ) AS expected(id, file_size_limit)
    LEFT JOIN storage.buckets bucket USING (id)
    WHERE bucket.id IS NULL
       OR bucket.file_size_limit IS DISTINCT FROM expected.file_size_limit
  ) THEN
    RAISE EXCEPTION 'Barber image bucket limit contract mismatch';
  END IF;
END;
$limits$;

COMMIT;
