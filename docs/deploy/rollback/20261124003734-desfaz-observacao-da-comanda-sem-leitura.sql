-- Desfaz a 20261124003734: authenticated volta a ter o SELECT da tabela inteira, sem permissão por coluna.
BEGIN;

DO $tira$
DECLARE v_colunas text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO v_colunas
    FROM pg_attribute
   WHERE attrelid = 'public.comandas'::regclass AND attnum > 0 AND NOT attisdropped AND attname <> 'notes';
  EXECUTE format('REVOKE SELECT (%s) ON public.comandas FROM authenticated', v_colunas);
END
$tira$;

GRANT SELECT ON public.comandas TO authenticated;

COMMIT;
