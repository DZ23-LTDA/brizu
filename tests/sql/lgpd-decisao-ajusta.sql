-- Auxiliar private.brizu_lgpd_decisao_ajusta (migração 20261124003176): acrescenta ou tira UMA linha da lista de
-- decisões LGPD lendo a definição vigente, e FALHA FECHADO. Provas (numa transação desfeita):
--   a lista que a 003143 deixou continua inteira depois da linha desta migração (observação da equipe "apagar");
--   acrescentar dá a lista antiga + 1; repetir não duplica; tirar volta à antiga; tirar de novo não faz nada;
--   âncora ausente ou repetida falha com mensagem clara; dono, search_path, SECURITY e permissões iguais.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE FUNCTION pg_temp.lista() RETURNS text[] LANGUAGE sql AS $f$
  SELECT array_agg(d.tabela || '|' || d.coluna || '|' || d.decisao ORDER BY d.tabela, d.coluna, d.decisao)
    FROM private.lgpd_decisao_por_tabela() d
$f$;
CREATE FUNCTION pg_temp.atributos() RETURNS text LANGUAGE sql AS $f$
  SELECT p.proowner::regrole::text || '|' || coalesce(p.proconfig::text, '') || '|' || p.prosecdef::text || '|' || p.provolatile::text
         || '|' || coalesce(p.proacl::text, '')
    FROM pg_proc p WHERE p.oid = 'private.lgpd_decisao_por_tabela()'::regprocedure
$f$;

DO $$
DECLARE
  v0 text[] := pg_temp.lista();
  v_attr text := pg_temp.atributos();
  v_ancora constant text := '(''public.appointments'', ''client_id'', ''manter''),';
  v_msg text;
BEGIN
  -- o que as migrações anteriores deixaram, e o que esta acrescentou
  PERFORM pg_temp.confere('public.brizu_observacoes_da_ficha|client_id|apagar' = ANY (v0), 'a decisão da observação da equipe (003143) sumiu');
  PERFORM pg_temp.confere('public.ficha_acessos|client_id|manter' = ANY (v0), 'a decisão de ficha_acessos não está na lista');
  PERFORM pg_temp.confere('public.aesthetic_anamnesis|client_id|reter' = ANY (v0), 'a lista antiga perdeu uma linha');

  -- acrescentar uma linha nova: antiga + 1
  PERFORM private.brizu_lgpd_decisao_ajusta('public.tabela_de_prova', 'client_id', 'apagar', v_ancora);
  PERFORM pg_temp.confere(cardinality(pg_temp.lista()) = cardinality(v0) + 1
    AND 'public.tabela_de_prova|client_id|apagar' = ANY (pg_temp.lista())
    AND NOT EXISTS (SELECT 1 FROM unnest(v0) x WHERE x <> ALL (pg_temp.lista())), 'a lista nova deve ser a antiga mais a linha');
  PERFORM pg_temp.confere(pg_temp.atributos() = v_attr, 'dono, search_path, SECURITY, volatilidade e permissões devem sair iguais');
  -- repetir não duplica
  PERFORM private.brizu_lgpd_decisao_ajusta('public.tabela_de_prova', 'client_id', 'apagar', v_ancora);
  PERFORM pg_temp.confere(cardinality(pg_temp.lista()) = cardinality(v0) + 1, 'reaplicar não pode duplicar a linha');
  -- tirar volta à lista antiga; tirar de novo não faz nada
  PERFORM private.brizu_lgpd_decisao_ajusta('public.tabela_de_prova', 'client_id', 'apagar', '', true);
  PERFORM pg_temp.confere(pg_temp.lista() = v0, 'tirar a linha deve devolver a lista antiga');
  PERFORM private.brizu_lgpd_decisao_ajusta('public.tabela_de_prova', 'client_id', 'apagar', '', true);
  PERFORM pg_temp.confere(pg_temp.lista() = v0 AND pg_temp.atributos() = v_attr, 'tirar de novo não faz nada');

  -- âncora que não existe: falha fechado, com mensagem clara, e nada muda
  BEGIN
    PERFORM private.brizu_lgpd_decisao_ajusta('public.outra_de_prova', 'client_id', 'apagar', '(''public.nao_existe'', ''client_id'', ''manter''),');
    RAISE EXCEPTION 'FALHOU: âncora ausente deveria falhar';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    PERFORM pg_temp.confere(v_msg LIKE '%ponto de inserção%aparece 0 vez%', 'mensagem da âncora ausente: ' || v_msg);
  END;
  -- âncora repetida (aparece em várias linhas): falha fechado
  BEGIN
    PERFORM private.brizu_lgpd_decisao_ajusta('public.outra_de_prova', 'client_id', 'apagar', '''client_id'', ''apagar'')');
    RAISE EXCEPTION 'FALHOU: âncora repetida deveria falhar';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    PERFORM pg_temp.confere(v_msg LIKE '%ponto de inserção%vez(es) (esperado 1)%', 'mensagem da âncora repetida: ' || v_msg);
  END;
  PERFORM pg_temp.confere(pg_temp.lista() = v0 AND pg_temp.atributos() = v_attr, 'as falhas não podem mudar a função');
END $$;

ROLLBACK;
