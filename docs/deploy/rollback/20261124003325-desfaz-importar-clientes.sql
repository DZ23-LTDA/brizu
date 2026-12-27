-- Rollback da 20261124003325 (importar clientes). Volta JUNTO com a 20261124003530, e DEPOIS dela. Volte o app ANTES: a tela
-- nova chama as funções. As fichas já importadas
-- ficam. O que se perde é o registro de quem importou e o poder de desfazer: desfaça antes o que ainda precisar.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.brizu_importacoes_de_clientes(uuid);
DROP FUNCTION IF EXISTS public.brizu_desfazer_importacao_de_clientes(uuid, uuid);
DROP FUNCTION IF EXISTS public.brizu_importar_clientes(uuid, uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.brizu_conferir_importacao_de_clientes(uuid, jsonb);
DROP FUNCTION IF EXISTS private.brizu_exige_gestao_para_importar(uuid);
DROP FUNCTION IF EXISTS private.brizu_conferir_linhas_de_clientes(uuid, jsonb);
DROP TABLE IF EXISTS private.brizu_fichas_importadas;
DROP TABLE IF EXISTS private.brizu_importacoes_de_clientes;

COMMIT;
