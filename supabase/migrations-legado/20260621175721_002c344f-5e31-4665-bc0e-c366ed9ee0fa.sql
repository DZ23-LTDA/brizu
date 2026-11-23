
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS ai_voice_mode text NOT NULL DEFAULT 'auto'
    CHECK (ai_voice_mode IN ('auto','audio_only','text_only','audio_plus_text')),
  ADD COLUMN IF NOT EXISTS ai_voice_profile text NOT NULL DEFAULT 'moderna'
    CHECK (ai_voice_profile IN ('premium','moderna','tradicional'));
