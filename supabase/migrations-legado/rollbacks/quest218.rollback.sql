-- Rollback Migration 218 (quest218-token-plaintext-nullable) — REHEARSAL ONLY.
-- Restaura NOT NULL nas colunas plaintext deprecadas. Linhas com NULL sao
-- normalizadas antes (rehearsal nao tem dados reais).
BEGIN;
UPDATE public.professional_calendar_tokens SET access_token = '' WHERE access_token IS NULL;
UPDATE public.professional_calendar_tokens SET refresh_token = '' WHERE refresh_token IS NULL;
ALTER TABLE public.professional_calendar_tokens ALTER COLUMN access_token SET NOT NULL;
ALTER TABLE public.professional_calendar_tokens ALTER COLUMN refresh_token SET NOT NULL;
COMMENT ON COLUMN public.professional_calendar_tokens.access_token IS NULL;
COMMENT ON COLUMN public.professional_calendar_tokens.refresh_token IS NULL;
COMMIT;
