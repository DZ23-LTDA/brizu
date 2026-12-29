-- Rollback da 20261124003586 (item 1.318): a sessão da plataforma volta a criar e editar artigo direto na tabela, sem a
-- conferência das imagens. REABRE a porta. O app não precisa voltar. Nenhum dado muda.
BEGIN;
SET LOCAL lock_timeout = '10s';

GRANT INSERT, UPDATE ON public.blog_posts TO authenticated;

DROP POLICY IF EXISTS "blog_posts: plataforma apaga" ON public.blog_posts;
DROP POLICY IF EXISTS "Admins manage posts" ON public.blog_posts;
CREATE POLICY "Admins manage posts" ON public.blog_posts TO authenticated
  USING (public.has_role((SELECT auth.uid()), 'super_admin'::public.app_role))
  WITH CHECK (public.has_role((SELECT auth.uid()), 'super_admin'::public.app_role));

COMMIT;
