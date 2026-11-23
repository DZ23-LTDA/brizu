
CREATE TABLE IF NOT EXISTS public.sofia_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  thread_id uuid REFERENCES public.sofia_threads(id) ON DELETE SET NULL,
  persona text NOT NULL DEFAULT 'default',
  action text NOT NULL,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  result jsonb,
  status text NOT NULL DEFAULT 'success' CHECK (status IN ('success','error','pending','approved','denied')),
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sofia_audit_user_idx ON public.sofia_audit_log(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sofia_audit_shop_idx ON public.sofia_audit_log(shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sofia_audit_action_idx ON public.sofia_audit_log(action);

GRANT SELECT, INSERT ON public.sofia_audit_log TO authenticated;
GRANT ALL ON public.sofia_audit_log TO service_role;

ALTER TABLE public.sofia_audit_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "sofia_audit_own_select" ON public.sofia_audit_log
  FOR SELECT TO authenticated USING (
    user_id = auth.uid() OR public.has_role(auth.uid(), 'super_admin')
  );

CREATE POLICY "sofia_audit_own_insert" ON public.sofia_audit_log
  FOR INSERT TO authenticated WITH CHECK (
    user_id = auth.uid() OR user_id IS NULL
  );
