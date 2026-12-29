-- Item 1.318 (20261124003586): artigo do blog só é criado e editado pelo servidor.
--   1. ATAQUE: plataforma, dona, cliente e anônimo não criam nem editam artigo pela API;
--   2. apagar segue só para a plataforma, pela sessão dela;
--   3. o servidor cria, edita e publica pela função do banco; publicar direto na tabela é recusado; o agendado sai quando a
--      rotina chama a função;
--   4. contraprova: com a regra de antes, a plataforma grava capa de outro site.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_o text, _veio text, _quer text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _quer THEN RAISE EXCEPTION 'FALHOU: %: esperado "%", veio "%"', _o, _quer, _veio; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('plataforma'), ('plataforma_s'), ('dona'), ('cliente'), ('categoria'), ('post');
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE plpgsql STABLE AS $f$
DECLARE v uuid;
BEGIN
  SELECT id INTO STRICT v FROM ids WHERE nome = _n;
  RETURN v;
END $f$;
-- roda como o papel da pessoa e devolve o que veio, "SEM PERMISSÃO" ou NADA (nenhuma linha)
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', CASE
      WHEN _quem IN ('anon', 'service_role') THEN json_build_object('role', _quem)
      WHEN _quem = 'plataforma' THEN json_build_object('role', 'authenticated', 'sub', pg_temp.id(_quem),
        'session_id', pg_temp.id('plataforma_s'), 'aal', 'aal2')
      ELSE json_build_object('role', 'authenticated', 'sub', pg_temp.id(_quem)) END::text, true);
  EXECUTE format('SET LOCAL ROLE %I', CASE WHEN _quem IN ('anon', 'service_role') THEN _quem ELSE 'authenticated' END);
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN v := 'SEM PERMISSÃO';
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN coalesce(v, 'NADA');
END $f$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at, created_at)
SELECT id, 'blog-' || id || '@teste.invalid', now(), now() FROM ids WHERE nome IN ('plataforma', 'dona', 'cliente');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
VALUES (pg_temp.id('plataforma_s'), pg_temp.id('plataforma'), now(), now(), 'aal2');
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('plataforma'), 'super_admin');
INSERT INTO public.blog_categories (id, name, slug)
VALUES (pg_temp.id('categoria'), 'Prova 1318', 'prova-' || pg_temp.id('categoria'));
INSERT INTO public.blog_posts (id, title, slug, content_md, status)
VALUES (pg_temp.id('post'), 'Artigo gravado antes', 'prova-' || pg_temp.id('post'), 'texto', 'draft');
SET LOCAL session_replication_role = origin;

-- 1 e 2
DO $$
DECLARE
  quem text;
  criar text := $q$INSERT INTO public.blog_posts (title, slug, content_md, cover_url)
    VALUES ('ataque', 'ataque-' || gen_random_uuid(), 'x', 'https://outro.invalid/a.jpg') RETURNING 'GRAVOU'$q$;
  editar text := format($q$UPDATE public.blog_posts SET cover_url = 'https://outro.invalid/a.jpg' WHERE id = %L RETURNING 'GRAVOU'$q$,
    pg_temp.id('post'));
  texto text := format($q$UPDATE public.blog_posts SET content_md = '![x](https://outro.invalid/a.jpg)' WHERE id = %L RETURNING 'GRAVOU'$q$,
    pg_temp.id('post'));
  apagar text := format($q$DELETE FROM public.blog_posts WHERE id = %L RETURNING 'APAGOU'$q$, pg_temp.id('post'));
BEGIN
  FOREACH quem IN ARRAY ARRAY['plataforma', 'dona', 'cliente', 'anon'] LOOP
    PERFORM pg_temp.confere(quem || ' cria', pg_temp.como(quem, criar), 'SEM PERMISSÃO');
    PERFORM pg_temp.confere(quem || ' troca a capa', pg_temp.como(quem, editar), 'SEM PERMISSÃO');
    PERFORM pg_temp.confere(quem || ' troca o texto', pg_temp.como(quem, texto), 'SEM PERMISSÃO');
  END LOOP;
  PERFORM pg_temp.confere('dona não apaga', pg_temp.como('dona', apagar), 'NADA');
  PERFORM pg_temp.confere('cliente não apaga', pg_temp.como('cliente', apagar), 'NADA');
  PERFORM pg_temp.confere('anônimo não apaga', pg_temp.como('anon', apagar), 'SEM PERMISSÃO');
  PERFORM pg_temp.confere('plataforma continua lendo o rascunho',
    pg_temp.como('plataforma', format($q$SELECT status FROM public.blog_posts WHERE id = %L$q$, pg_temp.id('post'))), 'draft');
  PERFORM pg_temp.confere('plataforma apaga', pg_temp.como('plataforma', apagar), 'APAGOU');
END $$;

-- 3
DO $$
DECLARE
  novo uuid := gen_random_uuid();
BEGIN
  PERFORM pg_temp.confere('servidor cria', pg_temp.como('service_role', format(
    $q$INSERT INTO public.blog_posts (id, title, slug, excerpt, content_md, cover_url, category_id, seo_title, seo_description, status)
       VALUES (%L, 'Como organizar a agenda da semana', %L, repeat('resumo ', 8), repeat('texto corrido ', 40), '/og-home.jpg', %L,
               'Como organizar a agenda', repeat('descrição ', 10), 'draft') RETURNING 'GRAVOU'$q$,
    novo, 'agenda-' || novo, pg_temp.id('categoria'))), 'GRAVOU');
  PERFORM pg_temp.confere('publicar direto na tabela é recusado', pg_temp.como('service_role', format(
    $q$UPDATE public.blog_posts SET status = 'published', published_at = now() WHERE id = %L RETURNING 'GRAVOU'$q$, novo)),
    'SEM PERMISSÃO');
  PERFORM pg_temp.confere('publica pela função', pg_temp.como('service_role', format(
    $q$SELECT ok || ' ' || status || ' ' || array_to_string(failures, ',') FROM public.dz23_publish_blog_post(%L)$q$, novo)),
    'true published ');
  PERFORM pg_temp.confere('servidor edita o publicado', pg_temp.como('service_role', format(
    $q$UPDATE public.blog_posts SET content_md = repeat('outro texto ', 45) WHERE id = %L RETURNING status$q$, novo)), 'published');
  PERFORM pg_temp.confere('servidor despublica', pg_temp.como('service_role', format(
    $q$UPDATE public.blog_posts SET status = 'draft', published_at = NULL, scheduled_for = NULL WHERE id = %L RETURNING status$q$,
    novo)), 'draft');
  PERFORM pg_temp.confere('agenda', pg_temp.como('service_role', format(
    $q$SELECT status FROM public.dz23_publish_blog_post(%L, now() + interval '1 day')$q$, novo)), 'scheduled');
  -- o dia chegou
  SET LOCAL session_replication_role = replica;
  UPDATE public.blog_posts SET scheduled_for = now() - interval '1 minute' WHERE id = novo;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere('o agendado vencido sai pela função', pg_temp.como('service_role', format(
    $q$SELECT ok || ' ' || status FROM public.dz23_publish_blog_post(%L)$q$, novo)), 'true published');
  -- edição que reprova: o artigo publicado não muda e não sai do ar
  BEGIN
    UPDATE public.blog_posts SET content_md = 'curto' WHERE id = novo;
    RAISE EXCEPTION 'FALHOU: publicado incompleto foi salvo';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  PERFORM pg_temp.confere('segue publicado', (SELECT status FROM public.blog_posts WHERE id = novo), 'published');
END $$;

-- 4: contraprova
GRANT INSERT, UPDATE ON public.blog_posts TO authenticated;
CREATE POLICY "prova: antes" ON public.blog_posts TO authenticated
  USING (public.has_role((SELECT auth.uid()), 'super_admin'::public.app_role))
  WITH CHECK (public.has_role((SELECT auth.uid()), 'super_admin'::public.app_role));
DO $$
BEGIN
  PERFORM pg_temp.confere('antes: a plataforma gravava capa de fora', pg_temp.como('plataforma',
    $q$INSERT INTO public.blog_posts (title, slug, content_md, cover_url)
       VALUES ('contraprova', 'contra-' || gen_random_uuid(), 'x', 'https://outro.invalid/a.jpg') RETURNING 'GRAVOU'$q$), 'GRAVOU');
END $$;

ROLLBACK;
