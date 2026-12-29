-- Desfaz 20261124003580 (código de chegada só para a equipe). Com o app parado, na mesma janela em que ele volta:
-- o app novo pede a função e o anterior, a coluna.
-- ANTES do rollback da 20261124003578 e do da 20261124003460.
-- ATENÇÃO: a sessão de suporte volta a ler o código e, com ele, a marcar chegada ou cancelar. Por isso encerra as abertas; para não
-- reabrir isso às próximas, volte também a 20261124003453.
BEGIN;
SET LOCAL lock_timeout = '10s';

LOCK TABLE private.brizu_sessoes_de_suporte IN SHARE ROW EXCLUSIVE MODE;
DELETE FROM auth.sessions a USING private.brizu_sessoes_de_suporte s WHERE a.id = s.session_id;
UPDATE private.brizu_sessoes_de_suporte SET encerrada_em = now() WHERE encerrada_em IS NULL;

GRANT SELECT (check_in_token) ON TABLE public.appointments TO authenticated;
COMMENT ON COLUMN public.appointments.check_in_token IS NULL;
DROP FUNCTION public.brizu_codigo_do_checkin(uuid);
COMMIT;

NOTIFY pgrst, 'reload schema';
