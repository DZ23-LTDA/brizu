-- Rollback da 20261124003593 (conta mudou de mãos). Depois dele, a saída do segundo fator em 7 dias e o desarme voltam a deixar uma janela
-- de 30 s em que um pedido do Auth já em andamento grava a senha do invasor. Só volte junto com o app, e saiba do risco.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF strpos(v_def, _de) = 0 THEN RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3593-rollback: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.brizu_concluir_saida_do_segundo_fator(uuid,uuid)',
  '  IF FOUND THEN PERFORM private.brizu_comecar_recuperacao(_user_id, _sessao); END IF;
  PERFORM private.brizu_marcar_troca_de_maos(_user_id);',
  '  IF FOUND THEN PERFORM private.brizu_comecar_recuperacao(_user_id, _sessao); END IF;');

SELECT pg_temp.trocar(
  'private.brizu_cadastro_desarmar_conta(uuid)',
  '  DELETE FROM auth.identities WHERE user_id = _user_id AND provider NOT IN (''email'', ''phone'');
  PERFORM private.brizu_marcar_troca_de_maos(_user_id);',
  '  DELETE FROM auth.identities WHERE user_id = _user_id AND provider NOT IN (''email'', ''phone'');');

SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_conta_mudou_de_maos'', ''em < pg_catalog.now() - interval ''''1 day''''''),',
  '(''public.device_tokens'', ''NOT is_active''),');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

-- volta para a versão que olha só a liberação 'email'
CREATE OR REPLACE FUNCTION private.brizu_acabou_de_concluir(_usuario uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_liberacoes l
                  WHERE l.user_id = _usuario AND l.tipo = 'email' AND l.usada_em > clock_timestamp() - interval '30 seconds'
                    AND l.transacao IS DISTINCT FROM pg_current_xact_id());
$$;

DROP FUNCTION private.brizu_marcar_troca_de_maos(uuid);
DROP TABLE private.brizu_conta_mudou_de_maos;

COMMIT;

NOTIFY pgrst, 'reload schema';
