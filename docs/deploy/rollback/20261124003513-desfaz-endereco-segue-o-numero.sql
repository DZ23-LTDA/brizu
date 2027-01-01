-- Rollback da 20261124003513 (o endereço segue o número). Volte o app ANTES: a troca de telefone chama a função daqui. Desfaça antes da
-- 20261124003497.
-- Depois dele, quem receber um número trocado volta a abrir a conta de quem o usava: não deixe assim. Os endereços já acertados ficam.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS zz_brizu_endereco_segue_o_numero ON auth.users;
DROP TRIGGER IF EXISTS zz_brizu_troca_solta_o_numero_antigo ON auth.users;
DROP FUNCTION private.brizu_endereco_segue_o_numero();
DROP FUNCTION private.brizu_troca_solta_o_numero_antigo();
DROP FUNCTION public.brizu_numero_serve_para_troca(uuid, text, text);

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3513: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'public.brizu_conta_do_whatsapp(text)',
  '    IF v_conta IS DISTINCT FROM private.brizu_conta_da_entrada_whatsapp(_fone) THEN CONTINUE; END IF;
', '');
SELECT pg_temp.trocar(
  'public.brizu_entrada_whatsapp(text,text,uuid,text)',
  '
  IF v_conta IS DISTINCT FROM private.brizu_conta_da_entrada_whatsapp(_fone) THEN v_email := NULL; END IF;', '');
SELECT pg_temp.trocar(
  'public.brizu_confirmar_telefone_whatsapp(uuid,text)',
  'IF NOT FOUND OR _user_id IS DISTINCT FROM private.brizu_conta_da_entrada_whatsapp(_fone) THEN',
  'IF NOT FOUND THEN');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
NOTIFY pgrst, 'reload schema';
