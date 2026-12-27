-- Rollback da 20261124003414 (segundo fator no login). A senha sozinha volta a abrir a conta de quem ativou o segundo fator, e quem usa o
-- código por e-mail o PERDE: precisa ligar de novo depois. Volte o app ANTES: ele chama as funções que saem.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.brizu_sessao_viva()'::regprocedure);
  v_novo text;
BEGIN
  v_novo := regexp_replace(v_def, '\s+-- segundo fator \(20261124003414\)\s+AND CASE.*?ELSE true\s+END', '');
  IF v_novo = v_def OR v_novo LIKE '%mfa_factors%' THEN
    RAISE EXCEPTION 'reversão da 20261124003414: brizu_sessao_viva não é a esperada';
  END IF;
  EXECUTE v_novo;

  v_def := pg_get_functiondef('private.brizu_cadastro_desarmar_conta(uuid)'::regprocedure);
  v_novo := replace(v_def, E'\n  DELETE FROM private.brizu_segundo_fator_email WHERE user_id = _user_id;', '');
  IF v_novo = v_def THEN
    RAISE EXCEPTION 'reversão da 20261124003414: brizu_cadastro_desarmar_conta não é a esperada';
  END IF;
  EXECUTE v_novo;

  -- só o motivo muda: o que outra migração acrescentou a esta função fica
  v_def := pg_get_functiondef('public.brizu_barrar_sessao_revogada()'::regprocedure);
  v_novo := regexp_replace(v_def, 'MESSAGE =\s+CASE WHEN public\.brizu_segundo_fator_pendente\(\)[^;]*;', 'MESSAGE = ''sessao_encerrada'';');
  IF v_novo = v_def THEN
    RAISE EXCEPTION 'reversão da 20261124003414: brizu_barrar_sessao_revogada não é a esperada';
  END IF;
  EXECUTE v_novo;
END $$;

DROP TRIGGER zz_brizu_fator_removido ON auth.mfa_factors;
DROP FUNCTION private.brizu_fator_removido();
DROP FUNCTION public.brizu_segundo_fator_pendente();
DROP FUNCTION public.brizu_sessao_por_chave(uuid, uuid);
DROP FUNCTION public.brizu_pedir_codigo_do_segundo_fator(uuid, uuid, text);
DROP FUNCTION public.brizu_conferir_codigo_do_segundo_fator(uuid, uuid, text, boolean);
DROP FUNCTION public.brizu_desligar_codigo_por_email(uuid, uuid);
DROP FUNCTION public.brizu_segundo_fator_da_conta(uuid);
DROP FUNCTION public.brizu_remover_chave(uuid, uuid);
DROP FUNCTION private.brizu_gravar_confirmacao(uuid, uuid, text);
DROP TABLE private.brizu_codigo_do_segundo_fator;
DROP TABLE private.brizu_sessao_confirmada;
DROP TABLE private.brizu_segundo_fator_email;

COMMIT;

NOTIFY pgrst, 'reload schema';
