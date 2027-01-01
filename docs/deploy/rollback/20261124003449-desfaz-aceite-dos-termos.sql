-- Rollback da 20261124003449 (aceite dos termos com versão). Volte o app ANTES, se ele já pede o aceite.
-- APAGA a prova de quem aceitou. Antes, guarde uma cópia:
--   \copy (select * from private.brizu_termos_aceites) to 'termos-aceites.csv' csv header
--   \copy (select * from public.brizu_termos_versoes) to 'termos-versoes.csv' csv header
-- Com a regra da contestação ligada (20261124003396), desligue-a primeiro: sem aceite, nenhuma venda nova a segue.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.exportar_dados_do_titular(uuid,text,text)'::regprocedure);
  v_trecho constant text := '''termos_aceitos'', (SELECT jsonb_agg(jsonb_build_object(''versao'', a.versao, ''estabelecimento'', a.shop_id, ''tela'', a.tela, ''em'', a.aceito_em) ORDER BY a.id)
                                FROM private.brizu_termos_aceites AS a WHERE a.user_id = u.id),
           ';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_trecho, ''))) / length(v_trecho) <> 1 THEN
    RAISE EXCEPTION 'reversão da 20261124003449: a exportação do titular não é a esperada';
  END IF;
  EXECUTE replace(v_def, v_trecho, '');
  -- a contestação perdida chama esta função: com ela instalada, volta a responder "nenhuma versão"
  IF to_regclass('private.brizu_regra_da_contestacao') IS NOT NULL THEN
    -- corpo e comentário iguais aos da 20261124003396
    CREATE OR REPLACE FUNCTION private.brizu_termos_aceitos(_shop_id uuid, _quando timestamptz) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $corpo$
  -- o aceite dos termos com versão ainda não existe: ninguém aceitou nada, e nenhum repasse é revertido
  SELECT NULL::integer
$corpo$;
    COMMENT ON FUNCTION private.brizu_termos_aceitos(uuid, timestamptz) IS
      'A versão dos termos que o estabelecimento tinha aceitado naquele instante. NULL: nenhuma. A frente do aceite dos termos substitui o corpo; a assinatura é o contrato com a contestação.';
  ELSE
    DROP FUNCTION private.brizu_termos_aceitos(uuid, timestamptz);
  END IF;
END $$;

DROP FUNCTION public.brizu_meus_termos();
DROP FUNCTION public.brizu_aceitar_termos(integer, text, uuid);
DROP FUNCTION public.brizu_publicar_termos(timestamptz, text, text, boolean, boolean);
DROP FUNCTION private.brizu_sessao_pode_aceitar();
DROP FUNCTION private.brizu_termos_exigidos();
DROP FUNCTION private.brizu_termos_em_vigor();
DROP TABLE private.brizu_termos_aceites;
DROP TABLE public.brizu_termos_versoes;
DROP FUNCTION private.brizu_termos_nao_mudam();
COMMIT;

NOTIFY pgrst, 'reload schema';
