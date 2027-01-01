-- Rollback da 20261124003606 (Notas do mês). Volte o app ANTES.
-- ATENÇÃO: o dia combinado com o contador e o registro das marcas desfeitas se perdem. O arquivo para, sem mudar nada, se houver
-- comanda marcada como resolvida fora: sem a marca, ela voltaria a aceitar nota pelo app, e a nota sairia em dobro.
-- Desfaça esta antes da 20261124003605 e da 20261124003598. Regere a ACL do corte depois.
BEGIN;
SET LOCAL lock_timeout = '10s';

LOCK TABLE private.brizu_nota_resolvida_fora IN ACCESS EXCLUSIVE MODE;
DO $marcas$
DECLARE
  v_marcas bigint;
BEGIN
  SELECT count(*) INTO v_marcas FROM private.brizu_nota_resolvida_fora f WHERE f.desfeita_em IS NULL;
  IF v_marcas > 0 THEN
    RAISE EXCEPTION 'Há % comanda(s) marcada(s) como resolvida(s) fora do Brizu: sem a marca, elas emitiriam em dobro. Nada mudou', v_marcas;
  END IF;
END $marcas$;

DO $conta$
DECLARE
  v_antes text := pg_get_functiondef('private.brizu_nota_conta(uuid)'::regprocedure);
  v_fora constant text :=
    E'\n    WHEN EXISTS (SELECT 1 FROM private.brizu_nota_resolvida_fora f WHERE f.comanda_id = _comanda_id AND f.desfeita_em IS NULL) THEN ''resolvida_fora''';
BEGIN
  IF position(v_fora IN v_antes) = 0 THEN
    RAISE EXCEPTION 'private.brizu_nota_conta() mudou de forma: tire a recusa "resolvida_fora" à mão';
  END IF;
  EXECUTE replace(v_antes, v_fora, '');
END $conta$;

DO $arquivo$
DECLARE
  v_antes text := pg_get_functiondef('public.brizu_exportar_para_o_contador(uuid,date,date)'::regprocedure);
  v_nota constant text := E' || CASE WHEN l.tipo = ''receita'' AND l.comanda IS NOT NULL\n'
    || E'                              THEN pg_catalog.jsonb_build_object(''nota'', private.brizu_nota_no_arquivo(_shop_id, l.comanda))\n'
    || E'                              ELSE ''{}''::jsonb END ORDER BY l.entry_date';
BEGIN
  IF position(v_nota IN v_antes) = 0 THEN
    RAISE EXCEPTION 'public.brizu_exportar_para_o_contador() mudou de forma: tire a nota das linhas à mão';
  END IF;
  EXECUTE replace(v_antes, v_nota, ' ORDER BY l.entry_date');
END $arquivo$;

DROP FUNCTION public.brizu_notas_do_mes(uuid, uuid, date, text, timestamptz, uuid);
DROP FUNCTION public.brizu_nota_resolver_fora(uuid, uuid, uuid, text, text);
DROP FUNCTION public.brizu_nota_resolver_fora_desfazer(uuid, uuid, uuid);
DROP FUNCTION public.brizu_nota_dia_do_contador_gravar(uuid, uuid, integer);
DROP FUNCTION private.brizu_nota_no_arquivo(uuid, uuid);
DROP FUNCTION private.brizu_nota_resumo(uuid);
DROP INDEX public.comandas_fechadas_da_loja;
ALTER TABLE private.brizu_nota_respostas DROP COLUMN dia_do_contador;
DROP TABLE private.brizu_nota_resolvida_fora;

NOTIFY pgrst, 'reload schema';
COMMIT;
