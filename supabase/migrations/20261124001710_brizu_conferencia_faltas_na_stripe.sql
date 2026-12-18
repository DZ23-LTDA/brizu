-- Conferência na Stripe das faltas presas em cobrança ('pending'), a cada 10
-- minutos (correção 2c, pendência "reconciliação"). Mesmo padrão da 20261124001560:
-- URL montada de BARBER_HOOK_BASE_URL e cabeçalho x-cron-secret com o CRON_SECRET,
-- os dois lidos do Vault na hora; nome de job único; idempotente (desagenda antes
-- de agendar). A rota (/api/public/hooks/faltas-conferencia) nunca cobra: só lê a
-- Stripe e resolve a falta para 'paid' ou 'failed' com compara-e-troca, então dois
-- disparos sobrepostos não lançam a receita duas vezes.

-- Receita da falta no razão, UMA vez por PaymentIntent (achado do Codex): a
-- cobrança e a conferência gravam external_ref = 'falta:<pi>' e o índice único
-- faz a repetição (inclusive depois de uma resposta perdida do banco) não
-- duplicar. Nulo para os lançamentos comuns (nulos não colidem no índice).
ALTER TABLE public.finance_entries ADD COLUMN IF NOT EXISTS external_ref text;
CREATE UNIQUE INDEX IF NOT EXISTS finance_entries_shop_external_ref_key
  ON public.finance_entries (shop_id, external_ref);
COMMENT ON COLUMN public.finance_entries.external_ref IS
  'Referência única do lançamento automático na loja (ex.: falta:<payment_intent>), para não lançar duas vezes';

-- Só o servidor grava external_ref (achado do DeepSeek): um lançamento manual
-- com 'falta:<pi>' forjado pela API ocuparia a referência e a receita
-- automática da falta seria ignorada pelo índice único.
CREATE OR REPLACE FUNCTION public.brizu_referencia_externa_so_servidor()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
     OR coalesce(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.external_ref IS NOT NULL THEN
    RAISE EXCEPTION 'a referência externa do lançamento só é gravada pelo servidor'
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.external_ref IS DISTINCT FROM OLD.external_ref THEN
    RAISE EXCEPTION 'a referência externa do lançamento só é gravada pelo servidor'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_referencia_externa_so_servidor() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_brizu_referencia_externa_so_servidor ON public.finance_entries;
CREATE TRIGGER trg_brizu_referencia_externa_so_servidor
  BEFORE INSERT OR UPDATE OF external_ref ON public.finance_entries
  FOR EACH ROW EXECUTE FUNCTION public.brizu_referencia_externa_so_servidor();

-- A falta está parada (sem UPDATE) há pelo menos _segundos, pelo relógio do
-- BANCO (achado do Codex): a carência que libera "nada cobrado" e a espera para
-- cobrar de novo não podem depender do relógio da aplicação.
-- Registro DURÁVEL de cada tentativa de cobrança de falta (achado do Codex),
-- gravado pelo servidor ANTES de chamar a Stripe: qual customer foi usado e
-- com qual chave. Antes de cobrar de novo, o servidor lista os PaymentIntents
-- de TODOS os customers já usados na falta (listagem da Stripe é consistente;
-- a busca por metadata não é). Só o servidor lê e grava.
CREATE TABLE IF NOT EXISTS public.brizu_tentativas_cobranca_falta (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.barber_no_show_events(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL,
  customer_id text NOT NULL,
  chave text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brizu_tentativas_cobranca_falta_evento_idx
  ON public.brizu_tentativas_cobranca_falta (event_id);
ALTER TABLE public.brizu_tentativas_cobranca_falta ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.brizu_tentativas_cobranca_falta FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.brizu_tentativas_cobranca_falta TO service_role;
COMMENT ON TABLE public.brizu_tentativas_cobranca_falta IS
  'Tentativas de cobrança de falta (customer e chave), gravadas antes da Stripe; base da conferência e da trava contra cobrança dupla';

CREATE OR REPLACE FUNCTION public.brizu_falta_parada_ha(_event_id uuid, _segundos integer)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT coalesce(
    (SELECT e.updated_at <= now() - make_interval(secs => greatest(_segundos, 0))
       FROM public.barber_no_show_events e
      WHERE e.id = _event_id),
    false);
$fn$;
REVOKE ALL ON FUNCTION public.brizu_falta_parada_ha(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_falta_parada_ha(uuid, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.brizu_agendar_conferencia_faltas()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     -- UMA linha de cada segredo (achado do Codex): com duplicata, a linha
     -- validada aqui poderia não ser a que o job lê depois
     OR (SELECT count(*) FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET') <> 1
     OR (SELECT count(*) FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL') <> 1
     OR NOT EXISTS (
       SELECT 1 FROM vault.decrypted_secrets
        -- segredo forte (achado do Codex): o mesmo mínimo de 32 caracteres que a
        -- trava de deploy exige; sem ele, não agenda
        WHERE name = 'CRON_SECRET' AND length(decrypted_secret) >= 32
          AND decrypted_secret !~ '\s')
     -- o segredo vai no cabeçalho: só https, salvo host local de desenvolvimento
     OR NOT EXISTS (
       SELECT 1 FROM vault.decrypted_secrets
        WHERE name = 'BARBER_HOOK_BASE_URL'
          AND (decrypted_secret ~ '^https://[^ ]+$'
               OR decrypted_secret ~ '^http://(localhost|127\.0\.0\.1|host\.docker\.internal)(:[0-9]{1,5})?(/[^ ]*)?$'))
  THEN
    RAISE WARNING 'brizu_agendar_conferencia_faltas: pg_cron/pg_net ou segredos do Vault ausentes ou vazios; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-conferencia-faltas') THEN
    PERFORM cron.unschedule('brizu-conferencia-faltas');
  END IF;

  PERFORM cron.schedule(
    'brizu-conferencia-faltas',
    '*/10 * * * *',
    $job$
      SELECT net.http_post(
        url := rtrim((
          SELECT decrypted_secret FROM vault.decrypted_secrets
          WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1
        ), '/') || '/api/public/hooks/faltas-conferencia',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (
            SELECT decrypted_secret FROM vault.decrypted_secrets
            WHERE name = 'CRON_SECRET' LIMIT 1
          )
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 55000
      );
    $job$
  );
  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.brizu_agendar_conferencia_faltas() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_conferencia_faltas() TO service_role;

-- Sem a conferência, falta presa em 'pending' não sai nunca (nem para 'paid',
-- nem para nova tentativa): a migração falha fechada, como a 20261124001560.
DO $$
BEGIN
  IF NOT public.brizu_agendar_conferencia_faltas() THEN
    RAISE EXCEPTION 'brizu_agendar_conferencia_faltas: pg_cron, pg_net ou segredos do Vault (CRON_SECRET, BARBER_HOOK_BASE_URL) ausentes; configure e aplique de novo';
  END IF;
END;
$$;
