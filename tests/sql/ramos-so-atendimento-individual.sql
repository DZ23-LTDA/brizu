-- Teste da migração 20261124003095 (R56: só atendimento individual) num Supabase descartável já migrado.
-- Prova pelo comportamento: o cadastro recusa os ramos 'aulas' e 'cursos', aceita 'academia', e o texto de
-- busca do ramo acha 'pilates' e 'personal' mas não 'yoga', 'crossfit' nem 'dança'. As duas buscas da
-- vitrine continuam usando esse texto. Tudo numa transação desfeita no fim (não deixa dado).
BEGIN;

INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES ('00000000-0000-4000-8000-0000000056a1', '00000000-0000-0000-0000-000000000000',
        'authenticated', 'authenticated', 'r56-dona@teste.invalid', now(), now(), now());

-- a busca casa o texto do ramo exatamente como search_barber_catalog e _nearby (dicionário 'simple')
CREATE FUNCTION pg_temp.ramo_acha(_ramos text[], _busca text) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT to_tsvector('simple', public.brizu_ramos_texto(_ramos)) @@ websearch_to_tsquery('simple', _busca)
$$;

DO $busca$
DECLARE
  f text;
BEGIN
  IF NOT pg_temp.ramo_acha(ARRAY['academia'], 'pilates') THEN
    RAISE EXCEPTION 'pilates deveria achar a academia';
  END IF;
  IF NOT pg_temp.ramo_acha(ARRAY['academia'], 'personal') THEN
    RAISE EXCEPTION 'personal deveria achar a academia';
  END IF;
  IF pg_temp.ramo_acha(ARRAY['academia'], 'yoga') OR pg_temp.ramo_acha(ARRAY['academia'], 'ioga') THEN
    RAISE EXCEPTION 'yoga não deveria achar loja só pelo ramo academia';
  END IF;
  IF pg_temp.ramo_acha(ARRAY['academia'], 'crossfit') OR pg_temp.ramo_acha(ARRAY['academia'], 'musculação') THEN
    RAISE EXCEPTION 'crossfit e musculação não deveriam achar loja só pelo ramo academia';
  END IF;
  -- os ramos que saíram não indexam nada, nem o próprio nome
  IF public.brizu_ramos_texto(ARRAY['aulas', 'cursos']) ~ '[a-z]' THEN
    RAISE EXCEPTION 'aulas e cursos ainda geram texto de busca: %', public.brizu_ramos_texto(ARRAY['aulas', 'cursos']);
  END IF;
  IF pg_temp.ramo_acha(ARRAY['academia', 'holistico', 'massagem'], 'dança') THEN
    RAISE EXCEPTION 'dança não deveria achar loja pelo ramo';
  END IF;
  -- os outros ramos seguem como antes
  IF NOT pg_temp.ramo_acha(ARRAY['nails'], 'manicure') OR NOT pg_temp.ramo_acha(ARRAY['holistico'], 'reiki') THEN
    RAISE EXCEPTION 'os demais ramos perderam palavras de busca';
  END IF;
  -- o texto gravado leva as palavras do ramo (20261124003512), e as duas buscas da vitrine, como estão no banco, leem dele
  IF pg_get_functiondef('private.brizu_refazer_texto_da_busca(uuid[],uuid[])'::regprocedure) NOT LIKE '%public.brizu_ramos_texto(p.ramos)%' THEN
    RAISE EXCEPTION 'o texto gravado da busca perdeu as palavras do ramo';
  END IF;
  FOREACH f IN ARRAY ARRAY['search_barber_catalog', 'search_barber_catalog_nearby'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                    WHERE n.nspname = 'public' AND p.proname = f
                      AND pg_get_functiondef(p.oid) LIKE '%private.brizu_buscar_no_texto(%') THEN
      RAISE EXCEPTION '% não lê o texto gravado', f;
    END IF;
  END LOOP;
END
$busca$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-0000000056a1","role":"authenticated"}', true);
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000056a1', true);

DO $cadastro$
DECLARE
  v_ramo text;
  loja uuid;
BEGIN
  FOREACH v_ramo IN ARRAY ARRAY['aulas', 'cursos'] LOOP
    BEGIN
      PERFORM public.brizu_criar_empresa('Estudio R56', 'estudio-r56-' || v_ramo, ARRAY['academia', v_ramo]);
      RAISE EXCEPTION 'aceitou o ramo %', v_ramo;
    EXCEPTION WHEN invalid_parameter_value THEN NULL; -- recusado antes de gravar (20261124003451)
    END;
    IF EXISTS (SELECT 1 FROM public.shops WHERE slug = 'estudio-r56-' || v_ramo) THEN
      RAISE EXCEPTION 'criou loja com o ramo %', v_ramo;
    END IF;
  END LOOP;

  -- 'Pilates e personal' continua com o id academia
  loja := public.brizu_criar_empresa('Studio Pilates R56', 'studio-pilates-r56', ARRAY['academia']);
  IF (SELECT ramos FROM public.shops WHERE id = loja) IS DISTINCT FROM ARRAY['academia'] THEN
    RAISE EXCEPTION 'a academia não foi criada com o ramo certo';
  END IF;

  -- loja que já existe também não passa a ter os ramos que saíram
  BEGIN
    PERFORM public.brizu_criar_empresa('Studio Pilates R56', 'studio-pilates-r56', ARRAY['academia', 'aulas']);
    RAISE EXCEPTION 'a repetição do cadastro gravou aulas';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; -- recusado antes de gravar (20261124003451)
  END;
  IF (SELECT ramos FROM public.shops WHERE id = loja) IS DISTINCT FROM ARRAY['academia'] THEN
    RAISE EXCEPTION 'a repetição recusada mudou os ramos da loja';
  END IF;
END
$cadastro$;

ROLLBACK;
