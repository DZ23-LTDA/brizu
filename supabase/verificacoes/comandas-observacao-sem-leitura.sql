-- Pós-voo da 20261124003734. Somente leitura.
BEGIN;
DO $$
BEGIN
  IF has_column_privilege('authenticated', 'public.comandas', 'notes', 'SELECT')
     OR has_column_privilege('anon', 'public.comandas', 'notes', 'SELECT') THEN
    RAISE EXCEPTION 'comandas.notes voltou a ser legível pela API';
  END IF;
  IF NOT has_column_privilege('authenticated', 'public.comandas', 'total_cents', 'SELECT') THEN
    RAISE EXCEPTION 'a tela perdeu a leitura das comandas';
  END IF;
  RAISE NOTICE 'ok: comandas.notes sem leitura pela API';
END $$;
ROLLBACK;
