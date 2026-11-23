-- Migration 218 (Quest R2): reconciliação de schema para os contratos
-- congelados (ad517db7). Achados da auditoria com tipos gerados contra o
-- rehearsal:
--
-- 1) §12/§13 (tokens Google somente criptografados at rest): a coluna
--    plaintext access_token/refresh_token era NOT NULL, impedindo o código
--    de limpar o plaintext (UPDATE com null falharia em runtime). O contrato
--    exige que após a criptografia o plaintext NUNCA persista.
--
--    Mitigação: tornar as colunas plaintext nullable e sem default, para que
--    o backend grave null assim que access_token_enc/refresh_token_enc forem
--    gravados. Nenhum dado é alterado; apenas a restrição é relaxada.
--    A migration 216 permanece byte-identical (SHA256 já publicado).

ALTER TABLE public.professional_calendar_tokens
  ALTER COLUMN access_token DROP NOT NULL;
ALTER TABLE public.professional_calendar_tokens
  ALTER COLUMN refresh_token DROP NOT NULL;

COMMENT ON COLUMN public.professional_calendar_tokens.access_token IS
  'DEPRECATED: plaintext; mantido apenas para compatibilidade retroativa. Usar access_token_enc (AES-256-GCM).';
COMMENT ON COLUMN public.professional_calendar_tokens.refresh_token IS
  'DEPRECATED: plaintext; mantido apenas para compatibilidade retroativa. Usar refresh_token_enc (AES-256-GCM).';
