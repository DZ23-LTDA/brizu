BEGIN;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  (
    'blog-covers',
    'blog-covers',
    false,
    10485760,
    ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/avif']
  ),
  (
    'whatsapp-media',
    'whatsapp-media',
    false,
    8000000,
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
    ]
  )
ON CONFLICT (id) DO UPDATE
SET
  name = EXCLUDED.name,
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Public Read blog-covers" ON storage.objects;
DROP POLICY IF EXISTS "Admins Upload blog-covers" ON storage.objects;
DROP POLICY IF EXISTS "Shop Members Access whatsapp-media" ON storage.objects;
DROP POLICY IF EXISTS "shop members upload whatsapp-media" ON storage.objects;
DROP POLICY IF EXISTS "shop members read whatsapp-media" ON storage.objects;
DROP POLICY IF EXISTS "shop members update whatsapp-media" ON storage.objects;
DROP POLICY IF EXISTS "shop members delete whatsapp-media" ON storage.objects;
DROP POLICY IF EXISTS "service_role full access whatsapp-media" ON storage.objects;

DO $drop_server_bucket_policies$
DECLARE
  policy_name text;
BEGIN
  FOR policy_name IN
    SELECT policy.polname
    FROM pg_policy policy
    WHERE policy.polrelid = 'storage.objects'::regclass
      AND (
        coalesce(pg_get_expr(policy.polqual, policy.polrelid), '') LIKE '%''blog-covers''%'
        OR coalesce(pg_get_expr(policy.polwithcheck, policy.polrelid), '') LIKE '%''blog-covers''%'
        OR coalesce(pg_get_expr(policy.polqual, policy.polrelid), '') LIKE '%''whatsapp-media''%'
        OR coalesce(pg_get_expr(policy.polwithcheck, policy.polrelid), '') LIKE '%''whatsapp-media''%'
      )
  LOOP
    EXECUTE format('DROP POLICY %I ON storage.objects', policy_name);
  END LOOP;
END
$drop_server_bucket_policies$;

DO $assertions$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_class relation
    WHERE relation.oid = 'storage.objects'::regclass
      AND relation.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'storage.objects must have row level security enabled';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (
      VALUES
        ('blog-covers', false, 10485760::bigint),
        ('whatsapp-media', false, 8000000::bigint)
    ) AS expected(id, public, file_size_limit)
    LEFT JOIN storage.buckets bucket USING (id)
    WHERE bucket.id IS NULL
       OR bucket.public IS DISTINCT FROM expected.public
       OR bucket.file_size_limit IS DISTINCT FROM expected.file_size_limit
  ) THEN
    RAISE EXCEPTION 'server storage bucket contract mismatch';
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
    RAISE EXCEPTION 'server-only bucket exposed by storage policy';
  END IF;
END;
$assertions$;

COMMIT;
