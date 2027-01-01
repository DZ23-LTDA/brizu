-- Rollback da 20261124003596 (item 1.390): o suporte volta a mudar as configurações SEM deixar rastro, e a leitura das mensalidades também.
-- Volte o app antes: o de agora não lê as mensalidades sem registrar. O que já foi registrado fica.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;
SELECT pg_temp.trocar('private.brizu_suporte_protegido()',
$de$     AND private.brizu_suporte_sem_rastro() = '{}'
$de$, '');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT g.tgrelid::regclass AS tabela FROM pg_trigger AS g WHERE g.tgname = 'zz_brizu_rastro_do_suporte' LOOP
    EXECUTE format('DROP TRIGGER zz_brizu_rastro_do_suporte ON %s', t.tabela);
  END LOOP;
END $$;
DROP FUNCTION public.brizu_suporte_consultou_cobranca(uuid, uuid, text, text);
DROP FUNCTION private.brizu_suporte_sem_rastro();
DROP FUNCTION private.brizu_rastro_do_suporte();
COMMIT;

NOTIFY pgrst, 'reload schema';
