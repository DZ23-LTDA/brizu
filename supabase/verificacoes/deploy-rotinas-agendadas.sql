-- Verificação OBRIGATÓRIA do deploy do Brizu (rodar como postgres no banco de
-- produção DEPOIS de configurar o Vault). Termina com ERRO se faltar alguma
-- rotina agendada — o deploy não deve ser liberado enquanto isto falhar.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/verificacoes/deploy-rotinas-agendadas.sql
--
-- Antes de rodar, agende o que for preciso (idempotente):
--   select public.brizu_agendar_faxina_fotos();   -- tem de devolver true
--   select public.brizu_agendar_renovacao_google(); -- tem de devolver true
--   select public.brizu_agendar_rotina_cobranca();  -- tem de devolver true

DO $$
DECLARE
  v_faltando text[] := '{}';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    v_faltando := array_append(v_faltando, 'extensao pg_cron');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    v_faltando := array_append(v_faltando, 'extensao pg_net');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET') THEN
    v_faltando := array_append(v_faltando, 'segredo CRON_SECRET no Vault');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL') THEN
    v_faltando := array_append(v_faltando, 'segredo BARBER_HOOK_BASE_URL no Vault');
  END IF;
  -- Não basta existir: tem de estar ATIVA, no horário certo e chamando a rota
  -- certa com os segredos do Vault (o comando gravado por
  -- brizu_agendar_faxina_fotos()).
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-faxina-fotos-assistente'
         AND active
         AND schedule = '30 4 * * *'
         AND command LIKE '%/api/public/hooks/faxina-fotos%'
         AND command LIKE '%BARBER_HOOK_BASE_URL%'
         AND command LIKE '%CRON_SECRET%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-faxina-fotos-assistente ativa e correta (chame brizu_agendar_faxina_fotos())');
  END IF;
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'barber-outbox-process') THEN
    v_faltando := array_append(v_faltando, 'rotina barber-outbox-process (fila de eventos)');
  END IF;

  -- Contatos do Google: conclui importações em lotes e recupera falhas.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-importar-contatos-google'
         AND active
         AND command LIKE '%brizu_importar_contatos_pendentes(false)%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-importar-contatos-google (Contatos do Google)');
  END IF;
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-varrer-contatos-google'
         AND active
         AND command LIKE '%brizu_importar_contatos_pendentes(true)%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-varrer-contatos-google (varredura diaria dos Contatos)');
  END IF;

  -- Google Agenda: canais de aviso vencem em 7 dias e precisam ser renovados.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-renovar-canais-google'
         AND active
         AND schedule = '15 * * * *'
         AND command LIKE '%/api/public/hooks/google-agenda-renovar%'
         AND command LIKE '%BARBER_HOOK_BASE_URL%'
         AND command LIKE '%CRON_SECRET%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-renovar-canais-google ativa e correta (chame brizu_agendar_renovacao_google())');
  END IF;

  -- Cobrança (09:00 e 10:00): registra o atraso após a carência e envia os lembretes (2 dias antes
  -- e nos 3 dias de carência).
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-rotina-cobranca'
         AND active
         AND schedule = '0 12,13 * * *'
         AND command LIKE '%/api/public/hooks/billing-reconcile%'
         AND command LIKE '%BARBER_HOOK_BASE_URL%'
         AND command LIKE '%CRON_SECRET%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-rotina-cobranca ativa e correta (chame brizu_agendar_rotina_cobranca())');
  END IF;

  -- Contatos exigem o token criptografado (o texto puro não é usado).
  IF EXISTS (
    SELECT 1 FROM public.professional_calendar_tokens
     WHERE provider = 'google'
       AND state = 'CONNECTED'
       AND 'https://www.googleapis.com/auth/contacts' = ANY (string_to_array(coalesce(scope, ''), ' '))
       AND refresh_token_enc IS NULL
  ) THEN
    v_faltando := array_append(v_faltando, 'conexoes Google com Contatos sem token criptografado (pedir reconexao)');
  END IF;

  IF cardinality(v_faltando) > 0 THEN
    RAISE EXCEPTION 'DEPLOY BLOQUEADO: falta %', array_to_string(v_faltando, '; ');
  END IF;
  RAISE NOTICE 'Rotinas agendadas OK';
END $$;
