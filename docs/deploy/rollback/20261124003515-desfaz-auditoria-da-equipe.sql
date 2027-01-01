-- Rollback da 20261124003515 (auditoria da equipe na mesma transação). Volte o app ANTES: o novo troca a dona pela rotina que sai.
-- Os registros já gravados ficam: auditoria não se apaga. Daqui em diante, a mudança na equipe volta a não deixar registro.
-- A marca de quando o histórico começou também fica: refazer a migração grava outra, e quem lê usa a mais nova.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER zz_auditar_equipe ON public.shop_members;
DROP TRIGGER zz_auditar_posse ON public.shops;
DROP FUNCTION private.brizu_auditar_equipe();

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003515: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('public.brizu_aceitar_convite_de_equipe(text, uuid)',
  'PERFORM pg_catalog.set_config(''brizu.ator_da_equipe'', _user_id::text, true); IF v_convite', 'IF v_convite');
SELECT pg_temp.trocar('public.redeem_shop_claim_invite(text, uuid, text[])',
  'PERFORM pg_catalog.set_config(''brizu.ator_da_equipe'', _user_id::text, true); UPDATE', 'UPDATE');
SELECT pg_temp.trocar('public.revogar_acesso_do_profissional(uuid, uuid, uuid, uuid)',
  'PERFORM pg_catalog.set_config(''brizu.ator_da_equipe'', _ator::text, true); DELETE', 'DELETE');
SELECT pg_temp.trocar('public.redeem_pre_registration_claim(text, uuid, text[])',
  'PERFORM pg_catalog.set_config(''brizu.ator_da_equipe'', _user_id::text, true); INSERT', 'INSERT');
SELECT pg_temp.trocar('public.brizu_plataforma_concluir_loja(uuid, uuid, uuid)',
  'PERFORM pg_catalog.set_config(''brizu.ator_da_equipe'', _ator::text, true); INSERT', 'INSERT');

DROP FUNCTION public.brizu_plataforma_trocar_dona(uuid, uuid, uuid, uuid, text, text, text, text, text);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
