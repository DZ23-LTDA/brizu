-- Rollback da 20261124003600 (o emissor de nota do estabelecimento). Volte o app ANTES.
-- ATENÇÃO: as chaves cadastradas e o registro de quem mexeu nelas se perdem; quem cadastrou terá de cadastrar de novo.
-- As chaves continuam valendo no emissor: se o motivo da volta for vazamento, cada estabelecimento precisa trocá-la lá.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION public.brizu_servico_na_nota_gravar(uuid, uuid, uuid, text, text);
DROP FUNCTION public.brizu_emissor_remover(uuid, uuid, uuid);
DROP FUNCTION public.brizu_emissor_testado(uuid, uuid, uuid, text, text, text);
DROP FUNCTION public.brizu_emissor_para_testar(uuid, uuid);
DROP FUNCTION public.brizu_emissor_gravar(uuid, uuid, text, text, text, uuid);
DROP FUNCTION public.brizu_emissor_ver(uuid, uuid);
DROP FUNCTION private.brizu_cnpj_da_loja(uuid);
DROP TABLE private.brizu_servico_na_nota;
DROP TABLE private.brizu_emissor_historico;
DROP TABLE private.brizu_emissor_da_loja;
COMMIT;

NOTIFY pgrst, 'reload schema';
