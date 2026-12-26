-- Fixture do e2e da remoção do catálogo (G4, perfil NÃO reivindicado).
--
-- Cria, com IDs FIXOS (e4c00000-…), só dados comerciais fictícios, sem tocar na
-- semente do CI (ci-semente-*):
--   - o usuário importador (e2e-remocao-importador@teste.invalid), que a
--     importação exige (created_by NOT NULL); não entra em nenhuma tela;
--   - uma importação manual;
--   - dois pré-cadastros publicados e não reivindicados, só com nome, endereço
--     comercial e ramo (sem telefone, foto, descrição, serviços com preço,
--     horários nem coordenadas), na "Cidade Prova Remoção"/ZZ:
--       e2e-remocao-vitrine  fica na vitrine (axe de /reivindicar e /remover);
--       e2e-remocao-remover  o spec pede a remoção dele.
-- Tudo sai no fim por scripts/e2e/remover-remocao-catalogo.sql, pelos mesmos IDs.
--
-- O token da execução entra no nome dos dois perfis e no arquivo da importação:
-- o spec só segue se o app mostrar esse nome (prova de que lê ESTE banco). Só
-- roda em banco marcado como local, e recusa se qualquer um dos IDs ou slugs já
-- existir (sobra de execução interrompida: rode a remoção antes).

\set ON_ERROR_STOP 1
\if :{?e2e_token}
\else
  \echo 'e2e_token é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif

SELECT set_config('brizu.e2e_token', :'e2e_token', false) \g /dev/null

DO $fixture$
DECLARE
  v_usuario uuid := 'e4c00000-0000-4000-8000-0000000000d1';
  v_importacao uuid := 'e4c00000-0000-4000-8000-0000000000a0';
  v_vitrine uuid := 'e4c00000-0000-4000-8000-0000000000b1';
  v_remover uuid := 'e4c00000-0000-4000-8000-0000000000b2';
  v_token text := current_setting('brizu.e2e_token');
  v_par record;
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  IF v_token !~ '^[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'recusado: token da execução inválido';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = v_usuario)
     OR EXISTS (SELECT 1 FROM public.marketplace_imports WHERE id = v_importacao)
     OR EXISTS (SELECT 1 FROM public.pre_registered_businesses
                 WHERE id IN (v_vitrine, v_remover)
                    OR (vertical = 'BARBER' AND slug IN ('e2e-remocao-vitrine', 'e2e-remocao-remover')))
     OR EXISTS (SELECT 1 FROM public.catalog_removal_requests
                 WHERE slug IN ('e2e-remocao-vitrine', 'e2e-remocao-remover')) THEN
    RAISE EXCEPTION 'recusado: dados do e2e da remoção já existem; rode scripts/e2e/remover-remocao-catalogo.sql';
  END IF;

  INSERT INTO auth.users (id, email) VALUES (v_usuario, 'e2e-remocao-importador@teste.invalid');
  INSERT INTO public.marketplace_imports (id, created_by, filename, vertical, source)
  VALUES (v_importacao, v_usuario, 'e2e-remocao-' || v_token || '.csv', 'BARBER', 'manual');

  FOR v_par IN
    SELECT * FROM (VALUES
      (v_vitrine, 'e2e-remocao-vitrine', 'Prova Vitrine ' || v_token, 'Rua da Prova, 10'),
      (v_remover, 'e2e-remocao-remover', 'Prova Remover ' || v_token, 'Rua da Prova, 20')
    ) AS t(id, slug, nome, endereco)
  LOOP
    INSERT INTO public.pre_registered_businesses (
      id, import_id, source, source_url, slug, status, readiness, identity_classification,
      record_hash, name, normalized_name, address, neighborhood, city, state, services,
      catalog_classification, provenance_status, catalog_visible, seo_indexable, vertical
    ) VALUES (
      v_par.id, v_importacao, 'e2e', 'https://teste.invalid/e2e/' || v_par.slug, v_par.slug,
      'PUBLISHED', 'READY', 'UNIQUE',
      encode(sha256(convert_to(v_par.slug || '-' || v_token, 'UTF8')), 'hex'),
      v_par.nome, lower(v_par.nome), v_par.endereco, 'Centro', 'Cidade Prova Remoção', 'ZZ',
      '[{"nome":"Corte"}]', 'READY_FOR_CATALOG', 'APPROVED', true, false, 'BARBER'
    );
  END LOOP;

  -- o que o app vai ler: os dois na projeção pública, não reivindicados e publicados
  IF (SELECT count(*) FROM public.barber_catalog_profiles_scoped
       WHERE pre_registration_id IN (v_vitrine, v_remover)
         AND claim_state = 'UNCLAIMED' AND published) <> 2 THEN
    RAISE EXCEPTION 'fixture: os dois perfis não ficaram na vitrine como não reivindicados';
  END IF;
  RAISE NOTICE 'fixture do e2e da remoção aplicada';
END $fixture$;
