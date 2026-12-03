-- Cobrança do cliente final (plano B11, fatia 3): reserva do horário enquanto o
-- cliente paga. O agendamento 'pending' já ocupa o horário (appointments_no_overlap);
-- payment_hold_until marca que ele aguarda pagamento online até aquele instante.
-- A varredura do servidor (/api/public/hooks/cobranca-cliente-varredura, a cada
-- minuto) confirma o pago, libera o vencido sem pagamento e encerra as sessões da
-- Stripe que já não valem. Coluna nova e opcional: não mexe em linhas existentes.
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS payment_hold_until timestamptz;

COMMENT ON COLUMN public.appointments.payment_hold_until IS
  'Aguardando pagamento online até este instante (B11.3). NULL = não aguarda.';

CREATE INDEX IF NOT EXISTS appointments_payment_hold_idx
  ON public.appointments (payment_hold_until)
  WHERE payment_hold_until IS NOT NULL;

-- Confirma o agendamento pago online: só 'pending'. Idempotente. (Reserva não é
-- pré-condição: rodada aberta antes desta migração também confirma.)
CREATE OR REPLACE FUNCTION public.brizu_confirmar_agendamento_pago(p_appointment_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_status public.appointment_status;
  v_hold timestamptz;
BEGIN
  SELECT status, payment_hold_until INTO v_status, v_hold
    FROM public.appointments WHERE id = p_appointment_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'inexistente'; END IF;
  IF v_status = 'confirmed' THEN
    UPDATE public.appointments SET payment_hold_until = NULL
     WHERE id = p_appointment_id AND payment_hold_until IS NOT NULL;
    RETURN 'ja_confirmado';
  END IF;
  IF v_status <> 'pending' THEN RETURN 'encerrado'; END IF;
  UPDATE public.appointments
     SET status = 'confirmed', payment_hold_until = NULL, updated_at = now()
   WHERE id = p_appointment_id;
  RETURN 'confirmado';
END;
$fn$;

-- Libera a reserva vencida sem pagamento: cancela só 'pending' cujo prazo passou.
-- Quem chama já conferiu na Stripe que nenhuma rodada foi paga.
CREATE OR REPLACE FUNCTION public.brizu_liberar_reserva_vencida(p_appointment_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_status public.appointment_status;
  v_hold timestamptz;
BEGIN
  SELECT status, payment_hold_until INTO v_status, v_hold
    FROM public.appointments WHERE id = p_appointment_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'inexistente'; END IF;
  IF v_hold IS NULL THEN RETURN 'sem_reserva'; END IF;
  IF v_status <> 'pending' THEN
    UPDATE public.appointments SET payment_hold_until = NULL WHERE id = p_appointment_id;
    RETURN 'encerrado';
  END IF;
  IF v_hold > now() THEN RETURN 'no_prazo'; END IF;
  -- dinheiro entrou ou está entrando: nunca libera
  IF EXISTS (
    SELECT 1 FROM public.customer_payments
     WHERE appointment_id = p_appointment_id
       AND status IN ('PAID', 'PROCESSING', 'PARTIALLY_REFUNDED', 'CHARGEBACK')
  ) THEN
    RETURN 'pagamento_existente';
  END IF;
  -- rodada desta cobrança ainda aberta: quem chama encerra na Stripe primeiro
  -- (PENDING de outro fluxo, como pagar no local, não segura o horário)
  IF EXISTS (
    SELECT 1 FROM public.customer_payments
     WHERE appointment_id = p_appointment_id AND status = 'PENDING'
       AND provider = 'STRIPE' AND idempotency_key LIKE 'agendamento:%'
  ) THEN
    RETURN 'rodada_aberta';
  END IF;
  UPDATE public.appointments
     SET status = 'canceled',
         payment_hold_until = NULL,
         cancelled_at = now(),
         cancellation_reason = 'pagamento_online_nao_concluido',
         updated_at = now()
   WHERE id = p_appointment_id;
  RETURN 'liberado';
END;
$fn$;

REVOKE ALL ON FUNCTION public.brizu_confirmar_agendamento_pago(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_liberar_reserva_vencida(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_confirmar_agendamento_pago(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_liberar_reserva_vencida(uuid) TO service_role;

-- Qualquer saída de 'pending' (confirmação manual, cancelamento, conclusão) encerra
-- a reserva: o lembrete e a varredura nunca veem uma reserva de agendamento fechado.
CREATE OR REPLACE FUNCTION public.brizu_limpar_reserva_ao_sair_de_pendente()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NEW.status IS DISTINCT FROM 'pending' THEN
    NEW.payment_hold_until := NULL;
  END IF;
  -- carimba quando foi cancelado (o cancelamento atômico não grava a hora): o
  -- estorno automático compara com a hora do pagamento
  IF NEW.status = 'canceled' AND OLD.status IS DISTINCT FROM 'canceled' THEN
    NEW.cancelled_at := coalesce(NEW.cancelled_at, now());
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS brizu_reserva_ao_sair_de_pendente ON public.appointments;
CREATE TRIGGER brizu_reserva_ao_sair_de_pendente
  BEFORE UPDATE OF status ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.brizu_limpar_reserva_ao_sair_de_pendente();

-- Trava de execução única das rotinas (lease com prazo): duas varreduras nunca
-- rodam juntas, e uma que morreu no meio libera sozinha quando o prazo vence.
CREATE TABLE IF NOT EXISTS public.brizu_rotina_trava (
  nome text PRIMARY KEY,
  ate timestamptz NOT NULL,
  dono uuid NOT NULL
);
ALTER TABLE public.brizu_rotina_trava ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.brizu_rotina_trava FROM PUBLIC, anon, authenticated;

-- Devolve o token de posse (NULL = ocupada). Renovar e soltar exigem o token:
-- uma passada lenta nunca solta nem renova a trava de outra.
CREATE OR REPLACE FUNCTION public.brizu_tentar_trava(p_nome text, p_segundos integer)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_dono uuid := gen_random_uuid();
  v_ok uuid;
BEGIN
  INSERT INTO public.brizu_rotina_trava (nome, ate, dono)
       VALUES (p_nome, now() + make_interval(secs => p_segundos), v_dono)
  ON CONFLICT (nome) DO UPDATE SET ate = EXCLUDED.ate, dono = EXCLUDED.dono
       WHERE public.brizu_rotina_trava.ate <= now()
  RETURNING dono INTO v_ok;
  RETURN v_ok;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.brizu_renovar_trava(p_nome text, p_dono uuid, p_segundos integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  UPDATE public.brizu_rotina_trava
     SET ate = now() + make_interval(secs => p_segundos)
   WHERE nome = p_nome AND dono = p_dono AND ate > now();
  RETURN FOUND;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.brizu_soltar_trava(p_nome text, p_dono uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  UPDATE public.brizu_rotina_trava SET ate = now() WHERE nome = p_nome AND dono = p_dono;
$fn$;

-- Lista de trabalho da varredura, por ESTADO (não por janela de tempo): nada que
-- precise de ação fica de fora para sempre. Cada tipo tem seu próprio limite.
--   confirmar: PAID de agendamento ainda 'pending' (pagou online = confirmado);
--   estornar:  PAID ainda sem nenhum estorno (um estorno manual parcial é decisão
--              da loja e nunca é completado sozinho), de uma rodada desta cobrança
--              (corpo congelado), quando o dinheiro chegou DEPOIS do fim do
--              agendamento: a varredura liberou o horário por falta de pagamento,
--              ou o pagamento é posterior ao cancelamento. Cancelar depois de pago,
--              no-show e passivo antigo ficam para o estorno manual (reter o sinal
--              é decisão da loja);
--   conferir:  PENDING das últimas 2 h (sessão pode estar viva: o servidor confere
--              conta, preço e reserva);
--   encerrar:  PENDING mais antigos (sessão já morta pela validade), em rodízio
--              pelo updated_at, para um travado não segurar os outros;
--   conciliar: PROCESSING (Pix gerado) sem notícia do webhook há 10 min: o
--              servidor confere na Stripe e aplica como o webhook faria;
--   liberar:   agendamento 'pending' com reserva vencida.
CREATE OR REPLACE FUNCTION public.brizu_cobranca_pendencias(p_limite integer)
RETURNS TABLE (tipo text, pagamento_id uuid, agendamento_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  (SELECT 'confirmar', p.id, p.appointment_id
     FROM public.customer_payments p
     JOIN public.appointments a ON a.id = p.appointment_id
    WHERE p.provider = 'STRIPE' AND p.status = 'PAID'
      -- só rodadas desta cobrança, deste agendamento
      AND p.idempotency_key LIKE 'agendamento:' || p.appointment_id::text || ':%'
      AND a.status = 'pending'
    ORDER BY p.updated_at ASC LIMIT p_limite)
  UNION ALL
  (SELECT 'estornar', p.id, p.appointment_id
     FROM public.customer_payments p
     JOIN public.appointments a ON a.id = p.appointment_id
    WHERE p.provider = 'STRIPE' AND p.status = 'PAID'
      -- só rodadas desta cobrança, deste agendamento (nunca dinheiro de outro fluxo)
      AND p.idempotency_key LIKE 'agendamento:' || p.appointment_id::text || ':%'
      AND p.refunded_cents = 0
      AND p.stripe_checkout_params IS NOT NULL
      -- nenhuma tentativa de estorno registrada (a B11.5 concilia as abertas)
      AND NOT EXISTS (
        SELECT 1 FROM public.customer_payment_refunds r WHERE r.payment_id = p.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.customer_payment_refund_attempts r WHERE r.payment_id = p.id
      )
      AND a.status = 'canceled'
      AND (
        -- a própria varredura liberou o horário por falta de pagamento
        a.cancellation_reason = 'pagamento_online_nao_concluido'
        -- ou o cliente pagou um agendamento que JÁ estava cancelado
        OR (a.cancelled_at IS NOT NULL AND p.paid_at > a.cancelled_at)
      )
    ORDER BY p.updated_at ASC LIMIT p_limite)
  UNION ALL
  (SELECT 'conferir', p.id, p.appointment_id
     FROM public.customer_payments p
    WHERE p.provider = 'STRIPE' AND p.status = 'PENDING'
      AND p.appointment_id IS NOT NULL AND p.idempotency_key LIKE 'agendamento:%'
      AND p.created_at >= now() - interval '2 hours'
    ORDER BY p.created_at DESC LIMIT p_limite)
  UNION ALL
  (SELECT 'encerrar', p.id, p.appointment_id
     FROM public.customer_payments p
    WHERE p.provider = 'STRIPE' AND p.status = 'PENDING'
      AND p.appointment_id IS NOT NULL AND p.idempotency_key LIKE 'agendamento:%'
      AND p.created_at < now() - interval '2 hours'
    ORDER BY p.updated_at ASC LIMIT p_limite)
  UNION ALL
  (SELECT 'conciliar', p.id, p.appointment_id
     FROM public.customer_payments p
    WHERE p.provider = 'STRIPE' AND p.status = 'PROCESSING'
      AND p.idempotency_key LIKE 'agendamento:' || p.appointment_id::text || ':%'
      AND p.updated_at < now() - interval '10 minutes'
    ORDER BY p.updated_at ASC LIMIT p_limite)
  UNION ALL
  (SELECT 'liberar', NULL::uuid, a.id
     FROM public.appointments a
    WHERE a.status = 'pending' AND a.payment_hold_until < now()
    ORDER BY a.payment_hold_until ASC LIMIT p_limite);
$fn$;

REVOKE ALL ON FUNCTION public.brizu_tentar_trava(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_soltar_trava(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_renovar_trava(text, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_cobranca_pendencias(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_tentar_trava(text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_soltar_trava(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_renovar_trava(text, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_cobranca_pendencias(integer) TO service_role;

-- Varredura a cada minuto (mesmo padrão das outras rotinas: segredos no Vault).
CREATE OR REPLACE FUNCTION public.brizu_agendar_varredura_cobranca_cliente()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     OR NOT EXISTS (
       SELECT 1 FROM vault.decrypted_secrets
        WHERE name = 'CRON_SECRET' AND nullif(trim(decrypted_secret), '') IS NOT NULL)
     OR NOT EXISTS (
       SELECT 1 FROM vault.decrypted_secrets
        WHERE name = 'BARBER_HOOK_BASE_URL' AND decrypted_secret ~ '^https?://[^ ]+$')
  THEN
    RAISE WARNING 'brizu_agendar_varredura_cobranca_cliente: pg_cron/pg_net ou segredos do Vault ausentes ou vazios; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-varredura-cobranca-cliente') THEN
    PERFORM cron.unschedule('brizu-varredura-cobranca-cliente');
  END IF;

  PERFORM cron.schedule(
    'brizu-varredura-cobranca-cliente',
    '* * * * *',
    $job$
      SELECT net.http_post(
        url := rtrim((
          SELECT decrypted_secret FROM vault.decrypted_secrets
          WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1
        ), '/') || '/api/public/hooks/cobranca-cliente-varredura',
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

REVOKE ALL ON FUNCTION public.brizu_agendar_varredura_cobranca_cliente() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_varredura_cobranca_cliente() TO service_role;

-- Sem a varredura, reserva vencida não libera o horário e o pago não confirma:
-- a migração falha fechada (como 20261124000100) em vez de passar sem o cron.
DO $$
BEGIN
  IF NOT public.brizu_agendar_varredura_cobranca_cliente() THEN
    RAISE EXCEPTION 'brizu_agendar_varredura_cobranca_cliente: pg_cron, pg_net ou segredos do Vault (CRON_SECRET, BARBER_HOOK_BASE_URL) ausentes; configure e aplique de novo';
  END IF;
END;
$$;
