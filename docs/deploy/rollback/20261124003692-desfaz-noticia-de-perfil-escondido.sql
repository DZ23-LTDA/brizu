-- Rollback da 20261124003692: a política de cliente volta a não olhar o perfil escondido, e a função sai. Nenhum dado muda.
-- Primeiro volte o app: ele conta com o banco para não mostrar notícia de perfil escondido.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY "customers read own shop news" ON public.shop_news;
CREATE POLICY "customers read own shop news" ON public.shop_news FOR SELECT TO authenticated USING ((active AND ((published_at IS NULL) OR (published_at <= now())) AND ((expires_at IS NULL) OR (expires_at > now())) AND (EXISTS ( SELECT 1
   FROM public.clients client
  WHERE ((client.shop_id = shop_news.shop_id) AND ((client.auth_user_id = ( SELECT auth.uid() AS uid)) OR (client.user_id = ( SELECT auth.uid() AS uid))))))));
DROP FUNCTION public.brizu_loja_escondida(uuid);

COMMIT;

NOTIFY pgrst, 'reload schema';
