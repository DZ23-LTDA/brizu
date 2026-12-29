-- Desfaz a 20261124003579: quem tem uma sessão aberta volta a pedir a troca de e-mail direto ao Auth, que manda a mensagem.
-- O aplicativo não muda. Quem nunca pediu troca volta a ficar sem data; quem já tinha pedido fica com uma data passada (a verdadeira não
-- foi guardada), porque as provas retroativas do cadastro dependem de saber que houve pedido. Antes da volta da 20261124003577.
BEGIN;

SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS zz_brizu_fechar_troca_de_email ON auth.users;
DROP TRIGGER IF EXISTS zz_brizu_descartar_codigo_da_troca ON auth.one_time_tokens;
UPDATE auth.users SET email_change_sent_at = NULL WHERE email_change_sent_at = private.brizu_troca_de_email_fechada(false);
UPDATE auth.users SET email_change_sent_at = 'epoch' WHERE email_change_sent_at = private.brizu_troca_de_email_fechada(true);

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION 'desfaz 3579: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'private.brizu_cadastro_provas_retroativas()',
  'coalesce(u.email_change_sent_at, private.brizu_troca_de_email_fechada(false)) = private.brizu_troca_de_email_fechada(false)',
  'u.email_change_sent_at IS NULL');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

DROP FUNCTION private.brizu_descartar_codigo_da_troca();
DROP FUNCTION private.brizu_fechar_troca_de_email();
DROP FUNCTION private.brizu_troca_de_email_fechada(boolean);

COMMIT;
