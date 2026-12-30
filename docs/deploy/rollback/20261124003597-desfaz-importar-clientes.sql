-- Rollback da 20261124003597 (importar clientes). Volta JUNTO com a 20261124003599, e DEPOIS dela. Volte o app ANTES: a tela
-- nova chama as funções. As fichas já importadas
-- ficam. O que se perde é o registro de quem importou e o poder de desfazer: desfaça antes o que ainda precisar.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- reverte os acréscimos LGPD da ida (troca de trecho): tira a decisão de private.brizu_fichas_importadas da lista
-- e o apagar dela da anonimização, antes de a tabela sair.
DO $patch$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('private.lgpd_decisao_por_tabela()'::regprocedure);
  EXECUTE replace(d, E'\n    ' || $q$('private.brizu_fichas_importadas', 'client_id', 'apagar'),$q$, '');
END $patch$;

DO $patch$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.lgpd_anonimizar_ficha(uuid,uuid)'::regprocedure);
  EXECUTE replace(d, E'\n    DELETE FROM private.brizu_fichas_importadas WHERE client_id = v_ficha.id;', '');
END $patch$;

DROP FUNCTION IF EXISTS public.brizu_importacoes_de_clientes(uuid);
DROP FUNCTION IF EXISTS public.brizu_desfazer_importacao_de_clientes(uuid, uuid);
DROP FUNCTION IF EXISTS public.brizu_importar_clientes(uuid, uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.brizu_conferir_importacao_de_clientes(uuid, jsonb);
DROP FUNCTION IF EXISTS private.brizu_exige_gestao_para_importar(uuid);
DROP FUNCTION IF EXISTS private.brizu_conferir_linhas_de_clientes(uuid, jsonb);
DROP TABLE IF EXISTS private.brizu_fichas_importadas;
DROP TABLE IF EXISTS private.brizu_importacoes_de_clientes;

COMMIT;
