-- Renovação dos canais do Google Agenda: o agendamento recusa segredo VAZIO ou
-- INVÁLIDO (achados do Codex). Antes bastava o segredo EXISTIR no Vault: um
-- CRON_SECRET ou BARBER_HOOK_BASE_URL vazio, curto, com espaço ou URL torta
-- agendava uma rotina que falharia a cada hora (ou chamaria endereço errado).
-- Agora vale a mesma regra da 20261124001710 e da trava de deploy: CRON_SECRET
-- com 32+ caracteres e sem espaços; URL https://dominio com a mesma regra da
-- trava (porta 1-65535, sem caminho, barra final, query ou fragmento), salvo
-- host local de desenvolvimento; uma linha só de cada. O contrato não muda:
-- faltou algo, devolve false e não cria nem altera rotina nenhuma (a prova
-- tests/sql/google-renovacao-prioridade-comportamento.sql depende disso).
-- O comando agendado é o mesmo da 20261124001330.

CREATE OR REPLACE FUNCTION public.brizu_agendar_renovacao_google()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  -- sem o Vault não há segredo: não agenda (e não falha a migração)
  IF to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE WARNING 'brizu_agendar_renovacao_google: Vault ausente; NÃO agendada.';
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     OR (SELECT count(*) FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET') <> 1
     OR (SELECT count(*) FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL') <> 1
     OR NOT EXISTS (
       SELECT 1 FROM vault.decrypted_secrets
        WHERE name = 'CRON_SECRET'
          AND length(decrypted_secret) >= 32
          AND decrypted_secret !~ '[[:space:]]')
     OR NOT EXISTS (
       SELECT 1 FROM vault.decrypted_secrets
        WHERE name = 'BARBER_HOOK_BASE_URL'
          AND (
            -- a MESMA regra da trava de deploy: https + domínio com rótulos DNS
            -- válidos, sem caminho, barra final, query nem fragmento; o nome
            -- DNS inteiro com até 253 caracteres
            (decrypted_secret ~ '^https://([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}(:[0-9]{1,5})?$'
             AND length(substring(decrypted_secret FROM '^https://([^:]+)')) <= 253)
            -- salvo host local de desenvolvimento
            OR decrypted_secret ~ '^http://(localhost|127\.0\.0\.1|host\.docker\.internal)(:[0-9]{1,5})?$')
          -- porta opcional, nos DOIS ramos, entre 1 e 65535
          AND coalesce(substring(decrypted_secret FROM ':([0-9]{1,5})$')::int BETWEEN 1 AND 65535, true))
  THEN
    RAISE WARNING 'brizu_agendar_renovacao_google: pg_cron/pg_net ausentes, ou segredos do Vault ausentes ou inválidos (CRON_SECRET com 32+ caracteres sem espaços; URL https://dominio sem caminho, barra final, query nem porta inválida); NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-renovar-canais-google') THEN
    PERFORM cron.unschedule('brizu-renovar-canais-google');
  END IF;

  PERFORM cron.schedule(
    'brizu-renovar-canais-google',
    '15 * * * *',
    $job$
      SELECT net.http_post(
        url := rtrim((
          SELECT decrypted_secret FROM vault.decrypted_secrets
          WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1
        ), '/') || '/api/public/hooks/google-agenda-renovar',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (
            SELECT decrypted_secret FROM vault.decrypted_secrets
            WHERE name = 'CRON_SECRET' LIMIT 1
          )
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 300000
      );
    $job$
  );
  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.brizu_agendar_renovacao_google() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_renovacao_google() TO service_role;

-- Reparo da rotina já agendada (achado do Codex): uma rotina criada antes,
-- quando os segredos existiam mas eram vazios ou inválidos, não pode seguir
-- ativa. Com a configuração válida, reagenda (mesmo comando); inválida,
-- DESAGENDA e diz o PORQUÊ (decisão do orquestrador: nunca desagendar calado),
-- no retorno ('desagendada:<motivo>') e num WARNING. Chamada abaixo e também
-- à mão, depois de corrigir o Vault (ver docs/deploy/coolify-variaveis.md).
CREATE OR REPLACE FUNCTION public.brizu_reparar_rotina_renovacao_google()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_motivo text;
  v_segredo text;
  v_url text;
BEGIN
  IF public.brizu_agendar_renovacao_google() THEN
    RETURN 'agendada';
  END IF;
  -- o porquê (só o NOME do problema; o valor do segredo nunca sai daqui)
  IF to_regclass('vault.decrypted_secrets') IS NULL THEN
    v_motivo := 'sem_vault';
  ELSIF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    v_motivo := 'sem_pg_cron';
  ELSIF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    v_motivo := 'sem_pg_net';
  ELSE
    SELECT decrypted_secret INTO v_segredo
      FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET' LIMIT 1;
    SELECT decrypted_secret INTO v_url
      FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1;
    v_motivo := CASE
      WHEN v_segredo IS NULL THEN 'cron_secret_ausente'
      WHEN v_segredo ~ '[[:space:]]' THEN 'cron_secret_com_espaco'
      WHEN length(v_segredo) < 32 THEN 'cron_secret_curto'
      WHEN v_url IS NULL THEN 'url_ausente'
      WHEN v_url ~ '[[:space:]]' THEN 'url_com_espaco'
      WHEN v_url ~ '/$' THEN 'url_com_barra_final'
      WHEN v_url ~ '^https?://[^/]+/' THEN 'url_com_caminho'
      WHEN v_url ~ '[?#@]' THEN 'url_com_query_fragmento_ou_credencial'
      WHEN v_url ~ ':([0-9]{1,5})$'
           AND NOT (substring(v_url FROM ':([0-9]{1,5})$')::int BETWEEN 1 AND 65535)
        THEN 'url_porta_invalida'
      WHEN v_url ~ '^http://' THEN 'url_http_fora_de_host_local'
      ELSE 'url_invalida'
    END;
  END IF;
  IF to_regclass('cron.job') IS NOT NULL
     AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-renovar-canais-google') THEN
    PERFORM cron.unschedule('brizu-renovar-canais-google');
    RAISE WARNING 'brizu-renovar-canais-google DESAGENDADA (motivo: %); corrija o Vault e chame brizu_reparar_rotina_renovacao_google()', v_motivo;
    RETURN 'desagendada:' || v_motivo;
  END IF;
  RAISE WARNING 'brizu-renovar-canais-google não agendada (motivo: %)', v_motivo;
  RETURN 'sem_rotina:' || v_motivo;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_reparar_rotina_renovacao_google() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_reparar_rotina_renovacao_google() TO service_role;

DO $$
BEGIN
  PERFORM public.brizu_reparar_rotina_renovacao_google();
END;
$$;
