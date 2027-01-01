-- Pós-voo da 20261124003733: a função saiu. Somente leitura.
BEGIN;
DO $$
BEGIN
  IF to_regprocedure('public.has_active_plan_any(uuid,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'public.has_active_plan_any ainda existe';
  END IF;
  RAISE NOTICE 'ok: has_active_plan_any saiu';
END $$;
ROLLBACK;
