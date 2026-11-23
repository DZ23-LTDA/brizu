ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ DEFAULT (now() + interval '14 days'),
  ADD COLUMN IF NOT EXISTS mp_preapproval_id TEXT,
  ADD COLUMN IF NOT EXISTS plan_cycle TEXT;

UPDATE public.shops SET trial_ends_at = created_at + interval '14 days' WHERE trial_ends_at IS NULL;