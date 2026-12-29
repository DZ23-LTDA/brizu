-- Desfaz a 20261124003577: as tentativas do segundo fator voltam a contar só por conta, e quem tem a senha volta a poder trancar a dona.
-- Volte o aplicativo antes: o novo chama brizu_tentativa_do_fator e brizu_registrar_link_do_servidor, e sem elas ninguém entra pelo
-- WhatsApp, pela chave de acesso ou pelo segundo fator. Os contadores em public.rate_limit_buckets vencem sozinhos.
-- Antes da volta da 20261124003572.
BEGIN;

SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS zz_brizu_link_do_email_aceito ON auth.users;
DROP TRIGGER IF EXISTS zz_brizu_marcar_sessao_do_email ON auth.sessions;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION 'desfaz 3577: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_links_do_servidor'', ''criado_em < pg_catalog.now() - interval ''''1 day''''''),',
  '(''public.device_tokens'', ''NOT is_active''),');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

DROP FUNCTION public.brizu_tentativa_do_fator(uuid, uuid, text, text);
DROP FUNCTION public.brizu_registrar_link_do_servidor(text);
DROP FUNCTION private.brizu_origem_da_sessao(uuid, uuid);
DROP FUNCTION private.brizu_marcar_sessao_do_email();
DROP FUNCTION private.brizu_link_do_email_aceito();
DROP TABLE private.brizu_links_do_servidor;
DROP TABLE private.brizu_sessoes_do_email;

COMMIT;

NOTIFY pgrst, 'reload schema';
