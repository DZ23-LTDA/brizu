-- Ninguém com login lê nem grava comandas.notes pela API (20261124003734); o resto da comanda segue legível.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_papel text;
  v_coluna text;
BEGIN
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_column_privilege(v_papel, 'public.comandas', 'notes', 'SELECT')
       OR has_column_privilege(v_papel, 'public.comandas', 'notes', 'INSERT')
       OR has_column_privilege(v_papel, 'public.comandas', 'notes', 'UPDATE') THEN
      RAISE EXCEPTION 'FALHOU: % alcança comandas.notes', v_papel;
    END IF;
  END LOOP;
  FOR v_coluna IN
    SELECT attname FROM pg_attribute
     WHERE attrelid = 'public.comandas'::regclass AND attnum > 0 AND NOT attisdropped AND attname <> 'notes'
  LOOP
    IF NOT has_column_privilege('authenticated', 'public.comandas', v_coluna, 'SELECT') THEN
      RAISE EXCEPTION 'FALHOU: a tela perdeu a coluna %', v_coluna;
    END IF;
  END LOOP;
  IF NOT has_column_privilege('service_role', 'public.comandas', 'notes', 'SELECT') THEN
    RAISE EXCEPTION 'FALHOU: o servidor perdeu a leitura da coluna';
  END IF;
END $$;

-- pela sessão de verdade: pedir a coluna (ou "*") é recusado, as outras respondem
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM id, status, total_cents FROM public.comandas;
  BEGIN
    PERFORM notes FROM public.comandas;
    RAISE EXCEPTION 'FALHOU: leu a observação';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    EXECUTE 'SELECT * FROM public.comandas';
    RAISE EXCEPTION 'FALHOU: "*" ainda traz a observação';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
ROLLBACK;
