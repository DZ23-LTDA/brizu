-- comandas.notes: nada grava nem mostra, mas quem tem login a lia pela API (SELECT da tabela inteira). A coluna fica (o
-- dado não se apaga); a leitura de authenticated passa a ser coluna a coluna, sem ela. A anonimização segue limpando.
-- ATENÇÃO: coluna nova em comandas precisa do GRANT SELECT (coluna) na própria migração, ou a tela não a lê.
-- ORDEM: o app novo (que não pede "*") antes desta migração.
-- Desfazer: docs/deploy/rollback/20261124003734-desfaz-observacao-da-comanda-sem-leitura.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

REVOKE SELECT ON public.comandas FROM authenticated;

DO $libera$
DECLARE v_colunas text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO v_colunas
    FROM pg_attribute
   WHERE attrelid = 'public.comandas'::regclass AND attnum > 0 AND NOT attisdropped AND attname <> 'notes';
  EXECUTE format('GRANT SELECT (%s) ON public.comandas TO authenticated', v_colunas);
END
$libera$;

COMMIT;
