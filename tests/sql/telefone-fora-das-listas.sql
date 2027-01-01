-- R64 (migração 20261124003352): com a chave pública ninguém copia o telefone dos estabelecimentos. Nenhuma coluna que
-- anon ou authenticated leem traz o número, nem pela busca; a função que o devolve é só do servidor, um por vez, e só
-- para estabelecimento reivindicado e visível. Dados próprios, desfeitos no ROLLBACK:
--   npm run test:db-local -- telefone-fora-das-listas
BEGIN;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona, 'telefone-3352@teste.invalid', now());
  -- 'publicado' está nas duas listas; 'importado' só em marketplace_shops, que não separa o reivindicado
  INSERT INTO public.shops (ramos, owner_id, name, slug, business_type, address, city, state, phone, plan_status,
                            claim_status, marketplace_visible, bookings_enabled)
  VALUES
    (ARRAY['barbearia'], v_dona, 'Prova 3352 a', 'prova-3352-publicado', 'barbearia', 'Rua 1', 'Brasília', 'DF', '61933520001', 'active', 'claimed',  true,  true),
    (ARRAY['barbearia'], v_dona, 'Prova 3352 b', 'prova-3352-importado', 'barbearia', 'Rua 2', 'Brasília', 'DF', '61933520002', 'active', 'imported', true,  true),
    (ARRAY['barbearia'], v_dona, 'Prova 3352 c', 'prova-3352-oculto',    'barbearia', 'Rua 3', 'Brasília', 'DF', '61933520003', 'active', 'claimed',  false, true);
  UPDATE private.brizu_prontidao_loja p SET pronta = true, reavaliar_em = now() + interval '1 hour'
    FROM public.shops s WHERE s.id = p.shop_id AND s.slug LIKE 'prova-3352-%';
END $$;

CREATE FUNCTION pg_temp.loja(_nome text) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS
  $$ SELECT id FROM public.shops WHERE slug = 'prova-3352-' || _nome $$;

-- as listas continuam trazendo o estabelecimento: sem isto a prova abaixo passaria vazia
DO $$
BEGIN
  IF (SELECT count(*) FROM public.marketplace_shops WHERE slug IN ('prova-3352-publicado', 'prova-3352-importado')) <> 2
     OR (SELECT count(*) FROM public.barber_catalog_profiles_scoped WHERE slug = 'prova-3352-publicado' AND published) <> 1 THEN
    RAISE EXCEPTION 'pré-condição: o estabelecimento da prova não está nas listas públicas';
  END IF;
END $$;

-- ATAQUE: com a chave pública ou uma conta qualquer, procurar o número em cada coluna legível e na busca
CREATE FUNCTION pg_temp.atacar() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v record;
  v_achou boolean;
  v_lidas int := 0;
BEGIN
  FOR v IN
    SELECT c.oid::regclass AS relacao, a.attname AS coluna
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE n.nspname IN ('public', 'dz23_public_projection') AND c.relkind IN ('r', 'v', 'm', 'p')
       AND has_schema_privilege(n.oid, 'USAGE') AND has_column_privilege(c.oid, a.attnum, 'SELECT')
  LOOP
    BEGIN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I::text LIKE ''%%6193352000%%'')', v.relacao, v.coluna)
        INTO v_achou;
    EXCEPTION WHEN insufficient_privilege THEN
      CONTINUE; -- a política ou a visão chama algo que este papel não pode: também não lê
    END;
    v_lidas := v_lidas + 1;
    IF v_achou THEN
      RAISE EXCEPTION '% lê o telefone em %.%', current_user, v.relacao, v.coluna;
    END IF;
  END LOOP;
  IF v_lidas < 50 THEN
    RAISE EXCEPTION 'a prova só leu % colunas como %', v_lidas, current_user;
  END IF;

  IF public.search_barber_catalog(_query => 'Prova 3352 a')::text NOT LIKE '%prova-3352-publicado%' THEN
    RAISE EXCEPTION 'pré-condição: a busca não achou o estabelecimento da prova';
  END IF;
  IF public.search_barber_catalog(_query => 'Prova 3352 a')::text LIKE '%6193352000%' THEN
    RAISE EXCEPTION '% lê o telefone pela busca', current_user;
  END IF;

  BEGIN
    PERFORM public.brizu_telefone_da_vitrine(pg_temp.loja('publicado'));
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN;
  END;
  RAISE EXCEPTION '% chamou a função do telefone direto', current_user;
END $$;

SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
SELECT pg_temp.atacar();
RESET ROLE;
SELECT set_config('request.jwt.claims',
                  jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid())::text, true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.atacar();
RESET ROLE;

-- o servidor recebe um por vez, e só o reivindicado e visível
SET LOCAL ROLE service_role;
DO $$
BEGIN
  IF public.brizu_telefone_da_vitrine(pg_temp.loja('publicado')) IS DISTINCT FROM '61933520001' THEN
    RAISE EXCEPTION 'o servidor não recebeu o telefone do estabelecimento publicado';
  END IF;
  IF public.brizu_telefone_da_vitrine(pg_temp.loja('importado')) IS NOT NULL
     OR public.brizu_telefone_da_vitrine(pg_temp.loja('oculto')) IS NOT NULL
     OR public.brizu_telefone_da_vitrine(gen_random_uuid()) IS NOT NULL THEN
    RAISE EXCEPTION 'telefone de estabelecimento não reivindicado, oculto ou inexistente';
  END IF;
END $$;
RESET ROLE;

ROLLBACK;
