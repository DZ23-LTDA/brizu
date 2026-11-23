
CREATE TABLE IF NOT EXISTS public.sofia_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'Nova conversa',
  persona text NOT NULL DEFAULT 'default',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sofia_threads_user_idx ON public.sofia_threads(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS sofia_threads_shop_idx ON public.sofia_threads(shop_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.sofia_threads TO authenticated;
GRANT ALL ON public.sofia_threads TO service_role;

ALTER TABLE public.sofia_threads ENABLE ROW LEVEL SECURITY;

CREATE POLICY "sofia_threads_own_select" ON public.sofia_threads
  FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY "sofia_threads_own_insert" ON public.sofia_threads
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
CREATE POLICY "sofia_threads_own_update" ON public.sofia_threads
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY "sofia_threads_own_delete" ON public.sofia_threads
  FOR DELETE TO authenticated USING (user_id = auth.uid());

CREATE TABLE IF NOT EXISTS public.sofia_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES public.sofia_threads(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant','system','tool')),
  parts jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sofia_messages_thread_idx ON public.sofia_messages(thread_id, created_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.sofia_messages TO authenticated;
GRANT ALL ON public.sofia_messages TO service_role;

ALTER TABLE public.sofia_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY "sofia_messages_own_select" ON public.sofia_messages
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.sofia_threads t WHERE t.id = thread_id AND t.user_id = auth.uid())
  );
CREATE POLICY "sofia_messages_own_insert" ON public.sofia_messages
  FOR INSERT TO authenticated WITH CHECK (
    EXISTS (SELECT 1 FROM public.sofia_threads t WHERE t.id = thread_id AND t.user_id = auth.uid())
  );
CREATE POLICY "sofia_messages_own_delete" ON public.sofia_messages
  FOR DELETE TO authenticated USING (
    EXISTS (SELECT 1 FROM public.sofia_threads t WHERE t.id = thread_id AND t.user_id = auth.uid())
  );
