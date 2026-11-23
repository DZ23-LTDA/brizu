ALTER TABLE public.shops
  ALTER COLUMN ai_voice_enabled SET DEFAULT true;

COMMENT ON COLUMN public.shops.ai_voice_enabled IS
  'Permite que a Sofia responda em audio conforme ai_voice_mode; habilitado por padrao para novos estabelecimentos.';
