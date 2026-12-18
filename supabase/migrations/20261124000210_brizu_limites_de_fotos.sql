-- =============================================================================
-- BRIZU — LIMITES DE UPLOAD DAS IMAGENS
--
-- Alinha os buckets ao que o código espera (src/lib/media/image-upload-boundary.ts).
-- Mesmo conteúdo da migração legada 20261022150000_barber_media_bucket_limits, que
-- nunca chegou à produção (conferido no backup de 2026-11-23: lá estavam 5 MB e
-- 10 MB). Falha antes de mexer se algum bucket de imagem não existir; não apaga
-- arquivos e não altera regras de acesso. Pode rodar de novo.
-- =============================================================================

DO $$
BEGIN
  IF (SELECT count(*) FROM storage.buckets WHERE id IN ('shop-assets', 'catalog-media', 'before-after', 'blog-covers')) <> 4 THEN
    RAISE EXCEPTION 'brizu_limites_de_fotos: required Barber image buckets are missing';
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
    FROM storage.buckets AS bucket
    JOIN (
      VALUES
        ('shop-assets', 2097152::bigint),
        ('catalog-media', 3145728::bigint),
        ('before-after', 3145728::bigint),
        ('blog-covers', 3145728::bigint)
    ) AS expected(id, file_size_limit) ON expected.id = bucket.id
    WHERE bucket.file_size_limit IS DISTINCT FROM expected.file_size_limit
  ) THEN
    RAISE EXCEPTION 'brizu_limites_de_fotos: image bucket limits did not converge';
  END IF;
END $$;
