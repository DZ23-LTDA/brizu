-- Fixture do e2e de "Mostrar mais resultados" (R58 F0.3): 45 pré-cadastros visíveis numa cidade só
-- deste teste, o que dá três lotes de 20, 20 e 5 em /sou-cliente. Nomes inventados, sem dado pessoal.
-- Idempotente: apaga os seus e grava de novo. O roteiro (scripts/e2e/agendamento-banco-local.sh) a
-- tira logo depois do teste, para a cidade não aparecer nas telas dos outros specs.
--
-- Aplicar com: psql -U postgres -d postgres -f busca-com-muitas-lojas.sql
BEGIN;
DELETE FROM public.pre_registered_businesses WHERE slug LIKE 'ci-semente-lote-%';
DELETE FROM public.marketplace_imports WHERE filename = 'ci-semente-lotes.csv';
WITH lista AS (
  INSERT INTO public.marketplace_imports (created_by, filename, vertical, source)
  SELECT owner_id, 'ci-semente-lotes.csv', 'BARBER', 'manual'
    FROM public.shops WHERE slug = 'ci-semente-loja-a'
  RETURNING id
)
INSERT INTO public.pre_registered_businesses (
  import_id, source, source_url, slug, status, readiness, identity_classification,
  record_hash, name, normalized_name, city, state, services, professionals, media,
  catalog_classification, provenance_status, catalog_visible, vertical
)
SELECT lista.id, 'teste', 'https://teste.invalid/lote/' || n, 'ci-semente-lote-' || n, 'PUBLISHED', 'READY',
       'UNIQUE', encode(sha256(convert_to('ci-semente-lote-' || n, 'UTF8')), 'hex'),
       'Lote ' || n, 'lote ' || n, 'Vila dos Lotes', 'DF', '[]', '[]', '[]',
       'READY_FOR_CATALOG', 'APPROVED', true, 'BARBER'
  FROM lista, (SELECT lpad(i::text, 2, '0') AS n FROM generate_series(1, 45) i) numeros;
DO $$
BEGIN
  IF (SELECT count(*) FROM public.barber_catalog_profiles_scoped
       WHERE cidade_busca = 'vila dos lotes' AND slug LIKE 'ci-semente-lote-%') <> 45 THEN
    RAISE EXCEPTION 'a fixture devia mostrar 45 perfis em Vila dos Lotes';
  END IF;
END $$;
COMMIT;
