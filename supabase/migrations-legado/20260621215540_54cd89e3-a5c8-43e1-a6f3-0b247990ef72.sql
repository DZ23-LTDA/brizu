
CREATE TABLE public.professional_calendar_tokens (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  professional_id UUID NOT NULL REFERENCES public.professionals(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'google' CHECK (provider IN ('google')),
  access_token TEXT NOT NULL,
  refresh_token TEXT,
  expires_at TIMESTAMPTZ,
  calendar_id TEXT DEFAULT 'primary',
  scope TEXT,
  email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (professional_id, provider)
);

CREATE INDEX idx_pct_professional ON public.professional_calendar_tokens(professional_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.professional_calendar_tokens TO authenticated;
GRANT ALL ON public.professional_calendar_tokens TO service_role;

ALTER TABLE public.professional_calendar_tokens ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Pro can view own calendar tokens"
ON public.professional_calendar_tokens FOR SELECT TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM public.professionals p
    WHERE p.id = professional_id AND p.user_id = auth.uid()
  )
  OR public.has_role(auth.uid(), 'owner')
  OR public.has_role(auth.uid(), 'admin')
  OR public.has_role(auth.uid(), 'super_admin')
);

CREATE POLICY "Pro can delete own calendar tokens"
ON public.professional_calendar_tokens FOR DELETE TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM public.professionals p
    WHERE p.id = professional_id AND p.user_id = auth.uid()
  )
  OR public.has_role(auth.uid(), 'owner')
  OR public.has_role(auth.uid(), 'admin')
  OR public.has_role(auth.uid(), 'super_admin')
);

CREATE TRIGGER trg_pct_updated_at
BEFORE UPDATE ON public.professional_calendar_tokens
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
