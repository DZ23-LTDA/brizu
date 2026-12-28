-- Rollback da 20261124003552. Desfaça ANTES da 20261124003538 e depois da 20261124003565. O app funciona com e sem ela.
-- Depois dele, quem ligou o aplicativo há mais de 30 dias volta a cancelar todo pedido sem provar o e-mail: não deixe assim. O pedido em
-- andamento mantém a exigência com que nasceu.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3552 (volta): trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.brizu_pedir_saida_do_segundo_fator(uuid,uuid)',
  '  -- ou um pedido já foi cancelado sem provar o e-mail (20261124003552): de novo, só com o código
  SELECT max(f.created_at) > pg_catalog.now() - interval ''30 days''
      OR EXISTS (SELECT 1 FROM private.brizu_saidas_canceladas_sem_codigo c WHERE c.user_id = _user_id)
    INTO v_recente
    FROM auth.mfa_factors f WHERE f.user_id = _user_id AND f.status::text = ''verified'';',
  '  SELECT max(f.created_at) > pg_catalog.now() - interval ''30 days'' INTO v_recente
    FROM auth.mfa_factors f WHERE f.user_id = _user_id AND f.status::text = ''verified'';');
SELECT pg_temp.trocar(
  'public.brizu_cancelar_saida_do_segundo_fator(uuid,boolean)',
  '  DELETE FROM private.brizu_saidas_do_segundo_fator p WHERE p.user_id = _user_id;
  IF _provou_email IS NOT TRUE THEN
    INSERT INTO private.brizu_saidas_canceladas_sem_codigo (user_id) VALUES (_user_id) ON CONFLICT (user_id) DO NOTHING;
  END IF;',
  '  DELETE FROM private.brizu_saidas_do_segundo_fator p WHERE p.user_id = _user_id;');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
DROP TABLE private.brizu_saidas_canceladas_sem_codigo;
COMMENT ON COLUMN private.brizu_saidas_do_segundo_fator.fator_recente IS NULL;
COMMIT;
