-- Rollback da 20261124003477 (telas dos termos). Volte o app ANTES: as telas chamam estas funções. Os aceites já gravados ficam.
BEGIN;
SET LOCAL lock_timeout = '10s';

REVOKE ALL ON FUNCTION public.brizu_meus_termos() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_aceitar_termos(integer, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_publicar_termos(timestamptz, text, text, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_meus_termos()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'versao', v.numero, 'resumo', v.resumo, 'vale_desde', v.vale_desde,
    'falta_eu', p.pode AND NOT EXISTS (SELECT 1 FROM private.brizu_termos_aceites a
                                        WHERE a.user_id = auth.uid() AND a.shop_id IS NULL AND a.versao >= private.brizu_termos_exigidos()),
    'faltam_lojas', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', s.id, 'nome', s.name) ORDER BY s.name, s.id)
                                FROM public.shops s
                               WHERE p.pode AND s.owner_id = auth.uid()
                                 AND NOT EXISTS (SELECT 1 FROM private.brizu_termos_aceites a
                                                  WHERE a.shop_id = s.id AND a.user_id = s.owner_id AND a.versao >= private.brizu_termos_exigidos())),
                             '[]'::jsonb))
    FROM public.brizu_termos_versoes v, (SELECT private.brizu_sessao_pode_aceitar() AS pode) p
   WHERE v.numero = private.brizu_termos_em_vigor();
$$;
COMMIT;

NOTIFY pgrst, 'reload schema';
