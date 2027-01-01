-- R61, fatia 4 (item e passo 1.171): em "baixar meus dados", quem marcou logado na ficha de OUTRA
-- pessoa recebe a prova da confirmação que fez (atendido_confirmacao_em e _versao): quando e a versão
-- do texto, sem o nome de quem foi atendido nem nada da ficha dela ("atendido" e "ficha_id" seguem
-- nulos nesse horário). Nas fichas do titular a prova já saía e continua saindo.
--
-- A confirmação é ato de quem reservou: só as reservas gravam appointments.atendido_declaracao_em,
-- no INSERT, com agendado_por = a conta logada (20261124003165); authenticated só tem SELECT em
-- appointments; trocar o nome sem confirmação nova, tirar o nome ou anonimizar a ficha apaga a prova
-- (gatilho brizu_atendido_da_mesma_ficha).
--
-- Como: a regra fica em private.brizu_exportacao_prova_de_quem_agendou, e a exportação EM VIGOR
-- (a que estiver no banco quando esta migração rodar) troca os dois CASE e a legenda de
-- "agendamentos" pela chamada. Se algum trecho não estiver lá exatamente uma vez, a migração falha
-- sem mudar nada: quem recriou a exportação antes precisa trazer a regra junto.
-- Prova: tests/sql/atendido-da-ficha.sql (seção H). Desfaz:
-- docs/deploy/rollback/20261124003431-desfaz-prova-de-quem-agendou-na-exportacao.sql
BEGIN;

CREATE FUNCTION private.brizu_exportacao_prova_de_quem_agendou(
  _na_ficha_do_titular boolean,
  _agendado_por uuid,
  _titular uuid
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  SELECT coalesce(_na_ficha_do_titular, false)
      OR (_titular IS NOT NULL AND _agendado_por IS NOT DISTINCT FROM _titular);
$$;
COMMENT ON FUNCTION private.brizu_exportacao_prova_de_quem_agendou(boolean, uuid, uuid) IS
  'A exportação do titular mostra a prova da confirmação de quem agendou para outra pessoa (quando e a versão): nas fichas do titular e no horário que ele marcou logado na ficha de outra pessoa (20261124003431). Nunca o nome nem a ficha alheia.';
REVOKE ALL ON FUNCTION private.brizu_exportacao_prova_de_quem_agendou(boolean, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- troca um trecho da definição em vigor (o mesmo da 20261124003311). Trecho ausente ou repetido: a
-- migração para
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
  $de$CASE WHEN a.client_id = ANY (v_fichas) THEN a.atendido_declaracao_em END$de$,
  $para$CASE WHEN private.brizu_exportacao_prova_de_quem_agendou(a.client_id = ANY (v_fichas), a.agendado_por, _user_id) THEN a.atendido_declaracao_em END$para$);
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
  $de$CASE WHEN a.client_id = ANY (v_fichas) THEN a.atendido_declaracao_versao END$de$,
  $para$CASE WHEN private.brizu_exportacao_prova_de_quem_agendou(a.client_id = ANY (v_fichas), a.agendado_por, _user_id) THEN a.atendido_declaracao_versao END$para$);
-- a legenda de "agendamentos" fica com as duas frases: a da 20261124003383 ("agendado_por_voce": só os
-- fatos do horário, nada da ficha da outra pessoa) e esta (ali também vai a confirmação que você fez ao
-- marcar). Quem mexer na legenda depois mantém as duas
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
  $de$quando foi confirmado que se podia agendar para essa pessoa, e a versão do texto.'$de$,
  $para$quando foi confirmado que se podia agendar para essa pessoa, e a versão do texto; no "agendado_por_voce", é a confirmação que você fez ao marcar (sem o nome de quem foi atendido).'$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

-- a regra entrou: a definição em vigor chama a função nas duas linhas da prova
DO $prova$
BEGIN
  IF (SELECT pg_catalog.count(*) FROM pg_catalog.regexp_matches(
        pg_catalog.pg_get_functiondef('public.exportar_dados_do_titular(uuid, text, text)'::regprocedure),
        'private\.brizu_exportacao_prova_de_quem_agendou\(', 'g')) <> 2 THEN
    RAISE EXCEPTION 'exportar_dados_do_titular não chama a regra da prova nas duas linhas';
  END IF;
END
$prova$;

COMMIT;
