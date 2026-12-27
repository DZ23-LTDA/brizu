-- Rollback da 20261124003415 (códigos de recuperação). Os códigos que as pessoas guardaram deixam de valer: quem perdeu o aparelho do segundo
-- fator fica sem saída. Desfaça junto com a 20261124003414, esta primeiro. Volte o app ANTES.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
DECLARE
  v_def text := pg_get_functiondef('private.brizu_cadastro_desarmar_conta(uuid)'::regprocedure);
  v_novo text := replace(v_def, E'\n  DELETE FROM private.brizu_codigos_de_recuperacao WHERE user_id = _user_id;', '');
BEGIN
  IF v_novo = v_def THEN
    RAISE EXCEPTION 'reversão da 20261124003415: brizu_cadastro_desarmar_conta não é a esperada';
  END IF;
  EXECUTE v_novo;
END $$;

DROP FUNCTION public.brizu_confirmacao_recente();
DROP FUNCTION public.brizu_desligar_segundo_fator_perdido(uuid, uuid);
DROP FUNCTION public.brizu_usar_codigo_de_recuperacao(uuid, uuid, text);
DROP FUNCTION public.brizu_codigos_de_recuperacao_restantes(uuid);
DROP FUNCTION public.brizu_gravar_codigos_de_recuperacao(uuid, text[]);
DROP TABLE private.brizu_codigos_de_recuperacao;

COMMIT;

NOTIFY pgrst, 'reload schema';
