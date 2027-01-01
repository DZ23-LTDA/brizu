-- Remove do banco LOCAL o que tests/e2e/fixtures/remocao-do-catalogo.sql criou e
-- o que o e2e da remoção do catálogo gravou: os pedidos de remoção dos dois
-- perfis, os pré-cadastros (os eventos deles saem em cascata), a importação e o
-- usuário importador, pelos IDs fixos e4c00000-…, numa transação só. Roda no fim
-- de toda execução (também no CI) e é a saída quando uma execução interrompida
-- deixou sobra. O balde do limite por IP (rate_limit_buckets, chave
-- pseudonimizada) não é da fixture: sai pela retenção em 2 dias.
--
-- Com o token da execução (`\set e2e_dono '<token>'`, o que o executor passa), só
-- apaga se a importação for DESTA execução (o token vai no nome do arquivo); sem
-- nada da fixture no banco, não faz nada (pedido órfão com os slugs da fixture
-- fica: nada prova que é desta execução). Sem o token (limpeza à mão de uma
-- sobra), apaga a fixture inteira pelos IDs e os pedidos órfãos com os slugs
-- dela; à mão, só com nenhum e2e da remoção em andamento.
\set ON_ERROR_STOP 1
\if :{?e2e_dono}
\else
  \set e2e_dono ''
\endif
SELECT set_config('brizu.e2e_dono', :'e2e_dono', false) \g /dev/null
BEGIN;
DO $remover$
DECLARE
  v_usuario uuid := 'e4c00000-0000-4000-8000-0000000000d1';
  v_importacao uuid := 'e4c00000-0000-4000-8000-0000000000a0';
  v_perfis uuid[] := ARRAY['e4c00000-0000-4000-8000-0000000000b1',
                           'e4c00000-0000-4000-8000-0000000000b2']::uuid[];
  v_slugs text[] := ARRAY['e2e-remocao-vitrine', 'e2e-remocao-remover'];
  v_dono text := current_setting('brizu.e2e_dono');
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  -- só o que é desta fixture: ID fixo E o e-mail, a importação e os slugs dela;
  -- importação com pré-cadastro de fora (ou usuário que importou outra coisa)
  -- não é só da fixture
  IF EXISTS (SELECT 1 FROM auth.users
              WHERE id = v_usuario AND coalesce(email, '') <> 'e2e-remocao-importador@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.pre_registered_businesses
                 WHERE id = ANY (v_perfis)
                   AND (import_id IS DISTINCT FROM v_importacao
                        OR NOT (coalesce(slug, '') = ANY (v_slugs))))
     OR EXISTS (SELECT 1 FROM public.pre_registered_businesses
                 WHERE import_id = v_importacao AND NOT (id = ANY (v_perfis)))
     OR EXISTS (SELECT 1 FROM public.marketplace_imports
                 WHERE created_by = v_usuario AND id <> v_importacao) THEN
    RAISE EXCEPTION 'recusado: há dado fora do e2e da remoção com estes IDs';
  END IF;
  IF v_dono <> '' THEN
    IF v_dono !~ '^[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'recusado: token da execução inválido';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.marketplace_imports WHERE id = v_importacao)
       AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_usuario)
       AND NOT EXISTS (SELECT 1 FROM public.pre_registered_businesses WHERE id = ANY (v_perfis)) THEN
      -- nada desta execução (a fixture pode ter recusado por sobra antiga). Um
      -- pedido órfão com os slugs da fixture não prova ser desta execução: fica,
      -- e a fixture seguinte recusa com a instrução de rodar esta remoção à mão
      -- (sem o token), que o apaga
      RAISE NOTICE 'nada do e2e da remoção desta execução no banco: nada a remover';
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.marketplace_imports
                    WHERE id = v_importacao AND filename = 'e2e-remocao-' || v_dono || '.csv') THEN
      RAISE EXCEPTION 'recusado: os dados do e2e da remoção são de outra execução; remova à mão sem o token';
    END IF;
  END IF;
  -- o pedido aponta para o perfil com ON DELETE SET NULL: sai antes, para não
  -- sobrar pedido órfão. Órfão já existente (slug da fixture, sem perfil) só sai
  -- na limpeza à mão, sem o token: com o token, nada prova que é desta execução
  DELETE FROM public.catalog_removal_requests
   WHERE pre_registration_id = ANY (v_perfis)
      OR (v_dono = '' AND pre_registration_id IS NULL AND slug = ANY (v_slugs));
  DELETE FROM public.pre_registered_businesses WHERE id = ANY (v_perfis);
  DELETE FROM public.marketplace_imports WHERE id = v_importacao;
  DELETE FROM auth.users WHERE id = v_usuario;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = v_usuario)
     OR EXISTS (SELECT 1 FROM public.marketplace_imports WHERE id = v_importacao)
     OR EXISTS (SELECT 1 FROM public.pre_registered_businesses WHERE id = ANY (v_perfis))
     OR EXISTS (SELECT 1 FROM public.pre_registration_events WHERE pre_registration_id = ANY (v_perfis))
     OR EXISTS (SELECT 1 FROM public.catalog_removal_requests WHERE slug = ANY (v_slugs)) THEN
    RAISE EXCEPTION 'a remoção do e2e da remoção deixou sobra';
  END IF;
  RAISE NOTICE 'dados do e2e da remoção removidos';
END $remover$;
COMMIT;
