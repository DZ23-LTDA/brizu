-- Desfaz a 20261124003401 (ficha do estabelecimento para o suporte). Volte o app ANTES: as telas novas chamam estas funções. As aberturas
-- deixam de aparecer para quem é responsável; o registro delas continua em platform_audit_log.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.exportar_dados_do_titular(uuid,text,text)'::regprocedure);
  v_trecho text;
BEGIN
  FOREACH v_trecho IN ARRAY ARRAY[
    'v_oito := v_oito || private.brizu_exportar_fichas_abertas(_user_id);
  ',
    ', ''fichas_abertas_pelo_suporte'', ''Quando a equipe do Brizu abriu a ficha do seu estabelecimento para atender você, e por quê.''
        '] LOOP
    IF (length(v_def) - length(replace(v_def, v_trecho, ''))) / length(v_trecho) <> 1 THEN
      RAISE EXCEPTION 'desfaz 3401: trecho não encontrado uma única vez na exportação';
    END IF;
    v_def := replace(v_def, v_trecho, '');
  END LOOP;
  EXECUTE v_def;
END $$;

DROP FUNCTION public.brizu_fichas_da_conta(uuid);
DROP FUNCTION public.brizu_suporte_ficha(uuid, uuid);
DROP FUNCTION public.brizu_suporte_abrir(uuid, uuid, text, text, text);
DROP FUNCTION private.brizu_exportar_fichas_abertas(uuid);
DROP FUNCTION private.brizu_fichas_abertas(uuid);
DROP FUNCTION private.brizu_suporte_exigir_papel(uuid);
DROP FUNCTION private.brizu_suporte_vale_ate(uuid, uuid);
DROP TABLE private.brizu_aberturas_da_ficha;

NOTIFY pgrst, 'reload schema';
COMMIT;
