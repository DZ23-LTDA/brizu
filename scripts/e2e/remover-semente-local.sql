-- Remove do banco LOCAL do PC a semente do CI (scripts/ci/semear-banco-descartavel.sql)
-- e o que o e2e do agendamento gravou nela. No CI o banco é descartável e isto
-- não roda. Só apaga o que é da semente, numa transação só: as lojas dela (A, B e
-- a do convite, que o grupo 3 do e2e cria) com as donas da semente, os 5 usuários
-- ci-semente-*@teste.invalid e o artigo de teste do blog.
\set ON_ERROR_STOP 1
BEGIN;
DO $remover$
DECLARE
  v_ids uuid[] := ARRAY['c1000000-0000-4000-8000-0000000000a1',
                        'c1000000-0000-4000-8000-0000000000b1',
                        'c1000000-0000-4000-8000-0000000000c1',
                        'c1000000-0000-4000-8000-0000000000c2',
                        -- o de dois contextos, também do grupo 3 (fixtures/usuario-com-dois-contextos.sql)
                        'c1000000-0000-4000-8000-0000000000e5']::uuid[];
  v_lojas uuid[];
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  SELECT array_agg(id) INTO v_lojas FROM public.shops
   WHERE slug IN ('ci-semente-loja-a', 'ci-semente-loja-b', 'ci-semente-loja-convite') AND owner_id = ANY (v_ids);
  -- usuário da semente dono de outra loja: não é só da semente, não apaga nada
  IF EXISTS (SELECT 1 FROM public.shops
              WHERE owner_id = ANY (v_ids) AND NOT (id = ANY (coalesce(v_lojas, '{}')))) THEN
    RAISE EXCEPTION 'recusado: usuário da semente é dono de loja fora da semente';
  END IF;
  IF v_lojas IS NOT NULL THEN
    DELETE FROM public.appointment_consumption_runs r
     USING public.appointments a
     WHERE r.appointment_id = a.id AND a.shop_id = ANY (v_lojas);
    DELETE FROM public.appointments WHERE shop_id = ANY (v_lojas);
    -- eventos das lojas da semente (sem chave estrangeira para a loja; o
    -- outbox sai em cascata com o domain_events e o que sobrar, direto)
    DELETE FROM public.domain_events WHERE tenant_id = ANY (v_lojas);
    DELETE FROM public.outbox_events WHERE tenant_id = ANY (v_lojas);
    -- os consentimentos são imutáveis (a guarda barra até a cascata): saem antes,
    -- só os das lojas da semente
    SET LOCAL session_replication_role = replica;
    DELETE FROM public.client_consents WHERE shop_id = ANY (v_lojas);
    SET LOCAL session_replication_role = origin;
    DELETE FROM public.shops WHERE id = ANY (v_lojas);
  END IF;
  -- os pré-cadastros do e2e de "Mostrar mais resultados", se o teste parou no meio
  DELETE FROM public.pre_registered_businesses WHERE slug LIKE 'ci-semente-lote-%';
  DELETE FROM public.marketplace_imports WHERE filename = 'ci-semente-lotes.csv';
  -- o artigo e a categoria do axe do blog (fixtures/blog-publicado.sql, grupo 3)
  DELETE FROM public.blog_posts WHERE slug = 'post-de-teste-axe' AND title = 'Post de teste do axe';
  DELETE FROM public.blog_categories c
   WHERE c.slug = 'gestao-de-salao' AND c.description = 'Categoria de teste do e2e de acessibilidade.'
     AND NOT EXISTS (SELECT 1 FROM public.blog_posts p WHERE p.category_id = c.id);
  DELETE FROM auth.users
   WHERE id = ANY (v_ids) AND email LIKE 'ci-semente-%@teste.invalid';
  RAISE NOTICE 'semente do CI removida do banco local';
END $remover$;
COMMIT;
