-- Item 1.211: a notícia passa a aparecer para o cliente do estabelecimento. A política de cliente ("customers read own shop
-- news") não olhava o perfil escondido pela plataforma (20261124003466): o que foi escondido por golpe ou conteúdo impróprio
-- chegaria ao cliente. A pública já exige perfil publicado.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.brizu_loja_escondida(_shop uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (SELECT 1 FROM private.perfis_escondidos e WHERE e.shop_id = _shop)
     AND EXISTS (SELECT 1 FROM public.clients c
                  WHERE c.shop_id = _shop AND (c.auth_user_id = auth.uid() OR c.user_id = auth.uid())
                    AND public.brizu_ficha_mostra(c.id, NULL))
$$;
COMMENT ON FUNCTION public.brizu_loja_escondida(uuid) IS
  'Brizu 3692: a plataforma escondeu o perfil deste estabelecimento? Só responde a quem enxerga a própria ficha nele, com o mesmo corte da política de clients (aparelho a confirmar); para os demais, não.';
REVOKE ALL ON FUNCTION public.brizu_loja_escondida(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_loja_escondida(uuid) TO authenticated;

DROP POLICY "customers read own shop news" ON public.shop_news;
CREATE POLICY "customers read own shop news" ON public.shop_news FOR SELECT TO authenticated USING ((active AND ((published_at IS NULL) OR (published_at <= now())) AND ((expires_at IS NULL) OR (expires_at > now())) AND (EXISTS ( SELECT 1
   FROM public.clients client
  WHERE ((client.shop_id = shop_news.shop_id) AND ((client.auth_user_id = ( SELECT auth.uid() AS uid)) OR (client.user_id = ( SELECT auth.uid() AS uid))) AND public.brizu_ficha_mostra(client.id, NULL)))) AND (NOT public.brizu_loja_escondida(shop_id))));

COMMIT;

NOTIFY pgrst, 'reload schema';
