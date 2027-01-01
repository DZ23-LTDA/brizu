DO $contract$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (
      VALUES
        (
          'blog-covers',
          false,
          -- limite do Brizu (migração 20261124000210_brizu_limites_de_fotos)
          3145728::bigint,
          ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/avif']::text[]
        ),
        (
          'whatsapp-media',
          false,
          8000000::bigint,
          ARRAY[
            'image/jpeg',
            'image/png',
            'image/webp',
            'image/gif',
            'video/mp4',
            'video/webm',
            'audio/ogg',
            'audio/mpeg',
            'audio/mp4',
            'audio/webm',
            'application/pdf'
          ]::text[]
        )
    ) AS expected(id, public, file_size_limit, allowed_mime_types)
    LEFT JOIN storage.buckets bucket USING (id)
    WHERE bucket.id IS NULL
       OR bucket.public IS DISTINCT FROM expected.public
       OR bucket.file_size_limit IS DISTINCT FROM expected.file_size_limit
       OR bucket.allowed_mime_types IS DISTINCT FROM expected.allowed_mime_types
  ) THEN
    RAISE EXCEPTION 'server storage bucket settings failed';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_policy policy
    WHERE policy.polrelid = 'storage.objects'::regclass
      AND (
        coalesce(pg_get_expr(policy.polqual, policy.polrelid), '') LIKE '%''blog-covers''%'
        OR coalesce(pg_get_expr(policy.polwithcheck, policy.polrelid), '') LIKE '%''blog-covers''%'
        OR coalesce(pg_get_expr(policy.polqual, policy.polrelid), '') LIKE '%''whatsapp-media''%'
        OR coalesce(pg_get_expr(policy.polwithcheck, policy.polrelid), '') LIKE '%''whatsapp-media''%'
      )
  ) THEN
    RAISE EXCEPTION 'server-only bucket policy exposure detected';
  END IF;

  IF NOT (
    SELECT relrowsecurity
    FROM pg_class
    WHERE oid = 'storage.objects'::regclass
  ) THEN
    RAISE EXCEPTION 'storage.objects RLS is disabled';
  END IF;
END;
$contract$;
