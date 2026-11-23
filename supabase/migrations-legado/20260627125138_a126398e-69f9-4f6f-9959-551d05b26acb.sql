DROP POLICY IF EXISTS sofia_audit_own_insert ON public.sofia_audit_log;
CREATE POLICY sofia_audit_own_insert ON public.sofia_audit_log
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());