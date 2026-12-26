-- R64-F, migração 20261124003387: a dona não põe como logo nem capa o arquivo de outro estabelecimento.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

-- quem barra SVG (que pode levar script) é o balde, no envio: só foto entra
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'shop-assets' AND NOT public
                    AND allowed_mime_types <@ ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/avif']) THEN
    RAISE EXCEPTION 'FALHOU: o balde shop-assets é público ou aceita arquivo que não é foto';
  END IF;
END $$;

DO $$
DECLARE
  v_a uuid;
  v_dona uuid;
  v_slug text;
  v_b uuid;
BEGIN
  SELECT s.id, s.owner_id, s.slug INTO v_a, v_dona, v_slug FROM public.shops s
   WHERE s.owner_id IS NOT NULL ORDER BY s.created_at LIMIT 1;
  SELECT s.id INTO v_b FROM public.shops s
   WHERE s.owner_id IS NOT NULL AND s.id <> v_a AND s.owner_id <> v_dona ORDER BY s.created_at LIMIT 1;
  IF v_a IS NULL OR v_b IS NULL THEN RAISE EXCEPTION 'pré-condição: são precisas duas lojas de donas diferentes'; END IF;
  -- a foto antiga fora do padrão, gravada antes do gatilho
  ALTER TABLE public.shops DISABLE TRIGGER brizu_logo_e_capa_da_propria_loja;
  UPDATE public.shops SET logo_url = 'antiga/logo.webp', cover_url = NULL WHERE id = v_a;
  ALTER TABLE public.shops ENABLE TRIGGER brizu_logo_e_capa_da_propria_loja;
  PERFORM set_config('brizu_teste.a', v_a::text, true);
  PERFORM set_config('brizu_teste.b', v_b::text, true);
  PERFORM set_config('brizu_teste.slug', v_slug, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_dona, 'role', 'authenticated')::text, true);
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_a uuid := current_setting('brizu_teste.a')::uuid;
  v_b text := current_setting('brizu_teste.b');
  v_slug text := current_setting('brizu_teste.slug');
  v_caminho text;
  v_msg text;
  v_linhas integer;
BEGIN
  -- o ataque: o caminho do outro estabelecimento, em cada pasta, como logo e como capa
  FOREACH v_caminho IN ARRAY ARRAY[v_b || '/logo-1.webp', 'gallery/' || v_b || '/1.webp',
                                   'imports/appbarber/' || v_slug || '-outra/0.webp', 'solta.webp',
                                   -- começa na própria pasta e sai dela
                                   v_a::text || '/../' || v_b || '/logo-1.webp',
                                   'gallery/' || v_a::text || '/../' || v_b || '/1.webp',
                                   'imports/appbarber/' || v_slug || '/../../../' || v_b || '/1.webp',
                                   v_a::text || '/./logo.webp', v_a::text || '//logo.webp',
                                   v_a::text || '/..%2F' || v_b || '%2Flogo-1.webp',
                                   v_a::text || '/..\' || v_b || '\logo-1.webp'] LOOP
    BEGIN
      UPDATE public.shops SET logo_url = v_caminho WHERE id = v_a;
      RAISE EXCEPTION 'FALHOU: aceitou como logo %', v_caminho;
    EXCEPTION WHEN insufficient_privilege THEN
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
      IF v_msg <> 'foto_de_outra_loja' THEN RAISE; END IF;
    END;
    BEGIN
      UPDATE public.shops SET cover_url = v_caminho WHERE id = v_a;
      RAISE EXCEPTION 'FALHOU: aceitou como capa %', v_caminho;
    EXCEPTION WHEN insufficient_privilege THEN
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
      IF v_msg <> 'foto_de_outra_loja' THEN RAISE; END IF;
    END;
  END LOOP;

  -- a foto antiga só vale no campo em que já estava: copiá-la para o outro é referência nova
  BEGIN
    UPDATE public.shops SET cover_url = 'antiga/logo.webp' WHERE id = v_a;
    RAISE EXCEPTION 'FALHOU: o logo antigo fora do padrão virou capa';
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'foto_de_outra_loja' THEN RAISE; END IF;
  END;

  -- a foto antiga não trava: a tela regrava logo e capa juntas ao salvar
  UPDATE public.shops SET logo_url = 'antiga/logo.webp', cover_url = v_a::text || '/capa-1.webp' WHERE id = v_a;
  GET DIAGNOSTICS v_linhas = ROW_COUNT;
  IF v_linhas <> 1 THEN RAISE EXCEPTION 'FALHOU: a dona com foto antiga não salvou a capa nova'; END IF;
  -- as fotos legítimas entram
  FOREACH v_caminho IN ARRAY ARRAY[v_a::text || '/logo-2.webp', 'gallery/' || v_a::text || '/2.webp',
                                   'imports/appbarber/' || v_slug || '/0.webp', 'https://exemplo.invalid/l.png', NULL] LOOP
    UPDATE public.shops SET logo_url = v_caminho WHERE id = v_a;
  END LOOP;
END $$;
RESET ROLE;

ROLLBACK;
