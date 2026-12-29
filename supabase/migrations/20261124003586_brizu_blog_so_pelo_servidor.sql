-- Artigo do blog só é criado e editado pelo servidor (item 1.318).
--
-- A plataforma gravava em blog_posts direto, com a própria sessão: capa, imagem de compartilhamento e imagem no texto de
-- qualquer site entravam sem conferência, e publicar pela tela esbarrava no gatilho que só aceita a função
-- dz23_publish_blog_post. Agora quem cria e edita é o app (src/lib/conteudo/blog-post.functions.ts), que confere as
-- imagens e publica pela função. Ler continua igual, e apagar continua pela sessão da plataforma: não leva endereço
-- nenhum. Nenhum dado muda.
--
-- Com o app antigo no ar, criar e editar pela tela falha até ele ser trocado.
-- Rollback: docs/deploy/rollback/20261124003586-desfaz-blog-so-pelo-servidor.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

REVOKE INSERT, UPDATE ON public.blog_posts FROM authenticated;

DROP POLICY IF EXISTS "Admins manage posts" ON public.blog_posts;
DROP POLICY IF EXISTS "blog_posts: plataforma apaga" ON public.blog_posts;
CREATE POLICY "blog_posts: plataforma apaga" ON public.blog_posts
  FOR DELETE TO authenticated
  USING (public.has_role((SELECT auth.uid()), 'super_admin'::public.app_role));

COMMIT;
