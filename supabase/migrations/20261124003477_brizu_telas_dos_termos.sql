-- As telas dos termos: o aceite na primeira entrada e a publicação de versão.
--
--   1. public.brizu_meus_termos passa a dizer também se a pessoa já aceitou alguma versão antes: é o que separa a primeira entrada da
--      versão nova, no texto da tela e na linha da prova.
--   2. As três funções da 20261124003449 abrem para quem está logado. Quem pode o quê continua decidido dentro de cada uma: a pessoa aceita
--      por si, a dona pelo estabelecimento, e só a super administração publica.
-- Nada é bloqueado para quem não aceita. Depois da 20261124003449, junto do app. Prova: tests/sql/aceite-dos-termos.sql. Roteiro: item 1.218.
-- Rollback: docs/deploy/rollback/20261124003477-desfaz-telas-dos-termos.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.brizu_meus_termos()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'versao', v.numero, 'resumo', v.resumo, 'vale_desde', v.vale_desde,
    'ja_aceitou', EXISTS (SELECT 1 FROM private.brizu_termos_aceites a WHERE p.pode AND a.user_id = auth.uid() AND a.shop_id IS NULL),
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

GRANT EXECUTE ON FUNCTION public.brizu_meus_termos() TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_aceitar_termos(integer, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_publicar_termos(timestamptz, text, text, boolean, boolean) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
