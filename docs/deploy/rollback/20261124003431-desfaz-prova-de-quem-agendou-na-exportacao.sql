-- Desfaz a 20261124003431: a exportação em vigor volta aos dois CASE de antes (a prova da confirmação
-- só nas fichas do titular) e à legenda de antes; a função privada sai. Falha sem mudar nada se a
-- definição em vigor não tiver os trechos da 3431 exatamente uma vez.
BEGIN;

-- troca um trecho da definição em vigor (o mesmo da 20261124003311). Trecho ausente ou repetido: para
CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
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

SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
  $de$CASE WHEN private.brizu_exportacao_prova_de_quem_agendou(a.client_id = ANY (v_fichas), a.agendado_por, _user_id) THEN a.atendido_declaracao_em END$de$,
  $para$CASE WHEN a.client_id = ANY (v_fichas) THEN a.atendido_declaracao_em END$para$);
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
  $de$CASE WHEN private.brizu_exportacao_prova_de_quem_agendou(a.client_id = ANY (v_fichas), a.agendado_por, _user_id) THEN a.atendido_declaracao_versao END$de$,
  $para$CASE WHEN a.client_id = ANY (v_fichas) THEN a.atendido_declaracao_versao END$para$);
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
  $de$quando foi confirmado que se podia agendar para essa pessoa, e a versão do texto; no "agendado_por_voce", é a confirmação que você fez ao marcar (sem o nome de quem foi atendido).'$de$,
  $para$quando foi confirmado que se podia agendar para essa pessoa, e a versão do texto.'$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

DROP FUNCTION private.brizu_exportacao_prova_de_quem_agendou(boolean, uuid, uuid);

COMMIT;
