-- Desfaz 20261124003430. Voltar primeiro o app.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.brizu_minhas_sessoes(uuid[]);
DROP FUNCTION IF EXISTS public.brizu_ha_sessao_pela_equipe(uuid);
DROP FUNCTION IF EXISTS public.brizu_minha_sessao(uuid);
DROP FUNCTION IF EXISTS public.brizu_sessao_pela_equipe(uuid);
DROP FUNCTION IF EXISTS public.brizu_sessao_da_comanda(uuid);
DROP FUNCTION IF EXISTS public.brizu_meu_recibo(uuid);
DROP FUNCTION IF EXISTS public.brizu_meus_recibos(uuid[]);
DROP FUNCTION IF EXISTS private.brizu_sessao_do_cliente(uuid);
DROP FUNCTION IF EXISTS private.brizu_sessao_no_balcao(uuid);
DROP FUNCTION IF EXISTS private.brizu_atende_no_balcao(uuid);
DROP FUNCTION IF EXISTS private.brizu_comprovante_de_sessao(uuid);
DROP FUNCTION IF EXISTS private.brizu_tem_comprovante_de_sessao(uuid);
DROP FUNCTION IF EXISTS private.brizu_sessao_de_pacote(uuid);
NOTIFY pgrst, 'reload schema';
COMMIT;
