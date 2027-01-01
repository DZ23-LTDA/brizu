-- Prova do TEC-16 (migração 20261124002140): o filtro de cidade do
-- marketplace roda NO BANCO, antes do limite de 200 linhas.
--   1. public.brizu_slug_cidade dá o mesmo slug de citySlug() do app (a lista
--      de pares abaixo é conferida também pelo teste unit
--      tests/unit/marketplace-cidade-no-banco.test.ts contra citySlug());
--      IMMUTABLE; anon e authenticated executam, PUBLIC não;
--   2. city_slug é a ÚLTIMA coluna das duas visões do marketplace, com as
--      mesmas opções de antes (a elegibilidade não muda);
--   3. 201 lojas prontas de São Paulo na frente do ranking (destaque e nome) e
--      lojas de Santa Bárbara d'Oeste (mesma UF) com acento e pontuação:
--      - a consulta ANTIGA (UF, ordem e limite, cidade filtrada depois) não
--        traz nenhuma de Santa Bárbara: o defeito;
--      - a consulta NOVA (city_slug na consulta, antes do limite), lida como
--        anon, traz as duas grafias elegíveis e não traz a loja fora da vitrine;
--      - a consulta do sitemap (city_slug e UF da mesma visão, as condições
--        da listagem, SEM seo_indexable, que nasce falso em toda loja: as
--        lojas daqui ficam com ele falso) publica
--        /buscar/sp/santa-barbara-d-oeste, a URL que a página filtra.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

-- 1) paridade do slug: (nome como o lojista digitou, slug de citySlug())
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('São José dos Campos', 'sao-jose-dos-campos'),
    ('SAO JOSE DOS CAMPOS', 'sao-jose-dos-campos'),
    ('  sao  jose -- dos campos ', 'sao-jose-dos-campos'),
    ('Embu-Guaçu', 'embu-guacu'),
    ('Santa Bárbara d''Oeste', 'santa-barbara-d-oeste'),
    ('SANTA BARBARA D OESTE', 'santa-barbara-d-oeste'),
    ('Pau D''Alho', 'pau-d-alho'),
    ('Itaúna (MG)', 'itauna-mg'),
    ('Ribeirão Preto/SP', 'ribeirao-preto-sp'),
    ('São Luís', 'sao-luis'),
    ('Brasília', 'brasilia'),
    ('Paraty – RJ', 'paraty-rj'),
    ('Água Boa', 'agua-boa'),
    ('Ijuí', 'ijui'),
    ('Xinguara 2', 'xinguara-2'),
    ('Æther Øster', 'ther-ster'),
    ('İstanbul', 'istanbul'),
    ('Straße', 'stra-e'),
    ('---', ''),
    ('', '')
  ) AS t(nome, slug) LOOP
    IF public.brizu_slug_cidade(r.nome) IS DISTINCT FROM r.slug THEN
      RAISE EXCEPTION 'slug de "%": esperado %, veio %', r.nome, r.slug, public.brizu_slug_cidade(r.nome);
    END IF;
  END LOOP;
  -- acento DECOMPOSTO (e + U+0301), como alguns teclados gravam
  IF public.brizu_slug_cidade('Bele' || chr(769) || 'm') IS DISTINCT FROM 'belem' THEN
    RAISE EXCEPTION 'acento decomposto: %', public.brizu_slug_cidade('Bele' || chr(769) || 'm');
  END IF;
  IF public.brizu_slug_cidade(NULL) IS DISTINCT FROM '' THEN
    RAISE EXCEPTION 'cidade nula devia dar slug vazio';
  END IF;
  IF (SELECT provolatile FROM pg_proc WHERE oid = 'public.brizu_slug_cidade(text)'::regprocedure) <> 'i' THEN
    RAISE EXCEPTION 'brizu_slug_cidade tem de ser IMMUTABLE';
  END IF;
  IF NOT has_function_privilege('anon', 'public.brizu_slug_cidade(text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_slug_cidade(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon e authenticated precisam executar brizu_slug_cidade (coluna das visões públicas)';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     WHERE p.oid = 'public.brizu_slug_cidade(text)'::regprocedure AND a.grantee = 0
  ) THEN
    RAISE EXCEPTION 'PUBLIC não pode executar brizu_slug_cidade';
  END IF;
END $$;

-- 2) city_slug no fim das duas visões (a 2770 só acrescentou uma coluna depois
--    dele), opções de antes
DO $$
DECLARE v text; v_ultima text; v_opts text[];
BEGIN
  FOREACH v IN ARRAY ARRAY['dz23_public_projection.marketplace_shops', 'public.marketplace_shops'] LOOP
    SELECT attname INTO v_ultima FROM pg_attribute
     WHERE attrelid = v::regclass AND attnum > 0 AND NOT attisdropped
       AND attname NOT IN ('booking_start_with_professional', 'destaque_posicao')
     ORDER BY attnum DESC LIMIT 1;
    IF v_ultima IS DISTINCT FROM 'city_slug' THEN
      RAISE EXCEPTION 'última coluna de % (fora as da 2770 e da 3640) devia ser city_slug, é %', v, v_ultima;
    END IF;
    SELECT reloptions INTO v_opts FROM pg_class WHERE oid = v::regclass;
    IF NOT v_opts @> ARRAY['security_barrier=true'] THEN
      RAISE EXCEPTION 'opções de % mudaram: %', v, v_opts;
    END IF;
  END LOOP;
  SELECT reloptions INTO v_opts FROM pg_class WHERE oid = 'public.marketplace_shops'::regclass;
  IF NOT v_opts @> ARRAY['security_invoker=false'] THEN
    RAISE EXCEPTION 'public.marketplace_shops devia seguir com security_invoker=false: %', v_opts;
  END IF;
END $$;

-- 3) cenário (como postgres, gatilhos desligados só nesta transação)
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-8000-00000000e001', 'dona-tec16@teste.invalid');

-- lojas prontas: vitrine, plano ativo em teste, agenda aberta, serviço público
-- com profissional e expediente
CREATE FUNCTION pg_temp.loja_pronta(_id uuid, _nome text, _slug text, _cidade text,
                                    _destaque boolean, _vitrine boolean DEFAULT true) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE _svc uuid := gen_random_uuid(); _pro uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, business_type, marketplace_visible,
                            plan_status, bookings_enabled, trial_ends_at, city, state,
                            address, marketplace_premium, seo_indexable)
  VALUES (ARRAY['barbearia'], _id, '00000000-0000-4000-8000-00000000e001', _nome, _slug, 'America/Sao_Paulo', 'barbearia',
          _vitrine, 'active', true, now() + interval '30 days', _cidade, 'SP',
          'Rua da Prova, 16', _destaque, false);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (_svc, _id, 'Corte', 50, 30, true, true);
  INSERT INTO public.professionals (id, shop_id, name, active) VALUES (_pro, _id, 'Pro', true);
  INSERT INTO public.professional_services (professional_id, service_id, shop_id) VALUES (_pro, _svc, _id);
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  VALUES (_id, 1, '09:00', '18:00', false);
END $$;

-- 201 de São Paulo, em destaque e com nomes que vêm antes no ranking
SELECT pg_temp.loja_pronta(gen_random_uuid(), 'Aaa Prova ' || lpad(i::text, 3, '0'),
                           'aaa-prova-tec16-' || i, 'São Paulo', true)
  FROM generate_series(1, 201) i;
-- Santa Bárbara d'Oeste: duas grafias elegíveis e uma fora da vitrine (o tipo
-- de negócio é sempre 'barbearia' no Brizu: a regra shops_motor_brizu recusa outro)
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e101', 'Zeta Barbearia', 'zeta-tec16',
                           'Santa Bárbara d''Oeste', false);
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e102', 'Zulu Barbearia', 'zulu-tec16',
                           'SANTA BARBARA D OESTE', false);
SELECT pg_temp.loja_pronta('00000000-0000-4000-8000-00000000e103', 'Zoom Fora da Vitrine', 'zoom-tec16',
                           'Santa Bárbara d''Oeste', false, false);
SET LOCAL session_replication_role = origin;

-- o que o app pede, lido como anon (a mesma visão, as mesmas condições)
SET LOCAL ROLE anon;
DO $$
DECLARE v_antiga int; v_nova text; v_sitemap int; v_sp int;
BEGIN
  -- consulta ANTIGA: UF, ordem e limite; a cidade só era filtrada depois
  SELECT count(*) INTO v_antiga FROM (
    SELECT city FROM public.marketplace_shops
     WHERE business_type IN ('barbearia') AND slug IS NOT NULL AND state ILIKE 'SP'
     ORDER BY marketplace_premium DESC, name, id
     LIMIT 200
  ) primeiras
  WHERE public.brizu_slug_cidade(city) = 'santa-barbara-d-oeste';
  IF v_antiga <> 0 THEN
    RAISE EXCEPTION 'cenário fraco: a consulta antiga já trazia % de Santa Bárbara', v_antiga;
  END IF;

  -- consulta NOVA: city_slug na consulta, antes do limite
  SELECT string_agg(name, ';' ORDER BY name) INTO v_nova FROM (
    SELECT name FROM public.marketplace_shops
     WHERE business_type IN ('barbearia') AND slug IS NOT NULL AND state ILIKE 'SP'
       AND city_slug = 'santa-barbara-d-oeste'
     ORDER BY marketplace_premium DESC, name, id
     LIMIT 200
  ) cidade;
  IF v_nova IS DISTINCT FROM 'Zeta Barbearia;Zulu Barbearia' THEN
    RAISE EXCEPTION 'consulta nova devia trazer as duas grafias elegíveis; trouxe %', v_nova;
  END IF;

  -- e São Paulo continua com as 201 (o limite corta em 200, a cidade não some)
  SELECT count(*) INTO v_sp FROM public.marketplace_shops
   WHERE business_type IN ('barbearia') AND state ILIKE 'SP' AND city_slug = 'sao-paulo'
     AND slug LIKE 'aaa-prova-tec16-%';
  IF v_sp <> 201 THEN
    RAISE EXCEPTION 'as 201 lojas de São Paulo deviam estar na vitrine; estão %', v_sp;
  END IF;

  -- sitemap: a cidade sai da mesma visão, com o slug que a página filtra
  SELECT count(*) INTO v_sitemap FROM public.marketplace_shops
   WHERE business_type IN ('barbearia') AND slug IS NOT NULL AND name IS NOT NULL AND city_slug IS NOT NULL
     AND state = 'SP' AND city_slug = 'santa-barbara-d-oeste';
  IF v_sitemap <> 2 THEN
    RAISE EXCEPTION 'sitemap devia ver as 2 lojas elegíveis de Santa Bárbara; viu %', v_sitemap;
  END IF;
END $$;
RESET ROLE;

SELECT 'OK marketplace-cidade-antes-do-limite' AS resultado;
ROLLBACK;
