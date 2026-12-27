-- Rollback da 20261124003433 (exportar com login recente e aviso à dona). A exportação volta a valer com sessão antiga e sem
-- avisar a dona; o registro em audit_logs continua. Volte o app ANTES: a rotina de avisos chama as funções que saem.
-- Se outra migração já usa private.brizu_login_recente ou a fila de avisos, desfaça aquela primeiro. Avisos não enviados se perdem.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION 'reversão da 3433: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.brizu_exportar_clientes(uuid,boolean)',
  '  IF NOT private.brizu_login_recente() THEN
    RAISE EXCEPTION ''LOGIN_RECENTE_NECESSARIO'' USING ERRCODE = ''P0001'';
  END IF;
', '');
SELECT pg_temp.trocar(
  'public.brizu_exportar_clientes(uuid,boolean)',
  '  -- a dona recebe quem, quando e quantos, também quando a saída foi pela conta dela: pode não ter sido ela
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
  SELECT s.owner_id, ''clientes.exportados'',
         pg_catalog.jsonb_build_object(
           ''estabelecimento'', s.name, ''fuso'', s.timezone, ''quando'', pg_catalog.clock_timestamp(), ''quantidade'', v_quantos,
           ''com_arquivados'', NOT _so_ativos, ''pela_dona'', s.owner_id = v_quem,
           ''quem'', (SELECT p.full_name FROM public.profiles p WHERE p.id = v_quem))
    FROM public.shops s
   WHERE s.id = _shop_id AND s.owner_id IS NOT NULL;

', '');
COMMENT ON FUNCTION public.brizu_exportar_clientes(uuid, boolean) IS
  'Lista inteira de clientes para o arquivo da dona ou da sócia, gravando antes o registro da saída em audit_logs. 5 por hora, por pessoa e estabelecimento.';
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '
      (''private.brizu_avisos_por_email'', ''criado_em < pg_catalog.now() - interval ''''30 days''''''),', '');

DROP FUNCTION public.brizu_registrar_envio_do_aviso(uuid, text, jsonb, text);
DROP FUNCTION public.brizu_avisos_a_enviar(integer);
DROP TABLE private.brizu_avisos_por_email;
DROP FUNCTION private.brizu_login_recente();

COMMIT;

NOTIFY pgrst, 'reload schema';
