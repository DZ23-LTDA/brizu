-- Agendamento web com a reserva do horário na MESMA transação (fecha o risco
-- residual da B11.4, decisão de 2026-11-28).
--
-- Antes: a rota criava o agendamento com book_appointment_guest e só depois a
-- cobrança (ou um UPDATE de fallback) gravava payment_hold_until. Se as duas
-- coisas falhassem, ficava um pending comum, sem reserva.
--
-- Agora a rota web chama esta função, que cria o agendamento pela original e,
-- se a loja vai cobrar online, grava a reserva antes do COMMIT. A original não
-- muda: book_appointment_whatsapp continua chamando-a, sem reserva (o cliente do
-- WhatsApp não paga online e teria o agendamento cancelado pela varredura).
--
-- Quando grava a reserva: as condições que a cobrança (cobrancaDoAgendamento,
-- src/lib/quest/cobranca-cliente.server.ts) decide pelo banco —
--   - conta da loja com subconta Stripe ligada e ACTIVE, e cartão ou Pix ligado;
--   - valor a cobrar online >= 50 centavos, calculado como valorACobrar: FULL =
--     preço; DEPOSIT PERCENTAGE = round(preço * min(%, 100) / 100); DEPOSIT
--     FIXED = deposit_value (em reais); o sinal nunca passa do preço.
-- Só a taxa da plataforma (variáveis de ambiente) e o bloqueio da chave de
-- produção fora de produção ficam fora do banco: nesses casos a cobrança
-- responde com recusa definitiva e a rota solta a reserva.
--
-- Idempotência: uma repetição com a mesma chave devolve o mesmo agendamento e
-- NÃO mexe na reserva (não encurta nem estende). A repetição é reconhecida antes
-- de chamar a original: chave de idempotência já gravada e válida, também na
-- mesma transação. Como segunda guarda, só um agendamento com created_at igual ao
-- início desta transação ganha reserva: um agendamento antigo nunca ganha depois.
--
-- 33 minutos = RESERVA_MINIMA_DO_HORARIO_MS (validade da sessão, 30 + 2 min,
-- mais 1 min de folga do relógio); um teste de unidade amarra os dois valores.

-- Depende da 20261124001560: a coluna payment_hold_until e a varredura que
-- libera a reserva vencida. O corpo plpgsql só resolve a coluna ao executar, e
-- uma reserva sem varredura nunca seria liberada: sem esta guarda, aplicar fora
-- de ordem (ou num banco com a 001560 pela metade) criaria agendamentos com
-- reserva que ninguém solta. Confere a coluna e cada função da varredura.
DO $$
DECLARE
  _f text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'appointments'
       AND column_name = 'payment_hold_until'
  ) THEN
    RAISE EXCEPTION 'aplicar a 20261124001560 antes da 20261124001580 (falta appointments.payment_hold_until)';
  END IF;
  FOREACH _f IN ARRAY ARRAY[
    'public.brizu_cobranca_pendencias(integer)',
    'public.brizu_liberar_reserva_vencida(uuid)',
    'public.brizu_confirmar_agendamento_pago(uuid)',
    'public.brizu_tentar_trava(text,integer)',
    'public.brizu_renovar_trava(text,uuid,integer)',
    'public.brizu_soltar_trava(text,uuid)'
  ] LOOP
    IF to_regprocedure(_f) IS NULL THEN
      RAISE EXCEPTION 'aplicar a 20261124001560 antes da 20261124001580 (falta %)', _f;
    END IF;
  END LOOP;
END
$$;

CREATE OR REPLACE FUNCTION public.book_appointment_guest_com_reserva(
  _shop_id uuid,
  _professional_id uuid,
  _service_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _guest_name text,
  _guest_phone text,
  _guest_email text DEFAULT NULL,
  _notes text DEFAULT NULL,
  _idempotency_key text DEFAULT NULL
)
RETURNS TABLE(ok boolean, appointment_id uuid, client_id uuid, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $fn$
DECLARE
  _r record;
  _repeticao boolean := false;
  _preco_centavos bigint;
  _valor bigint;
  _conta record;
BEGIN
  -- repetição: a chave já respondeu (nesta ou noutra transação) e vale ainda
  IF _idempotency_key IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.idempotency_keys i
       WHERE i.key = _idempotency_key AND i.expires_at > now()
    ) INTO _repeticao;
  END IF;

  SELECT b.ok, b.appointment_id, b.client_id, b.error INTO _r
    FROM public.book_appointment_guest(
      _shop_id, _professional_id, _service_id, _starts_at, _ends_at,
      _guest_name, _guest_phone, _guest_email, _notes, _idempotency_key
    ) AS b;

  IF _r.ok IS TRUE AND _r.appointment_id IS NOT NULL AND NOT _repeticao THEN
    SELECT t.policy_type, t.deposit_type, t.deposit_value INTO _conta
      FROM public.tenant_payment_accounts t
     WHERE t.shop_id = _shop_id
       AND t.policy_type IN ('FULL', 'DEPOSIT')
       AND t.stripe_status = 'ACTIVE'
       AND t.stripe_connected_account_id IS NOT NULL
       AND (t.card_enabled OR t.pix_enabled);

    IF FOUND THEN
      SELECT round(coalesce(a.price, 0) * 100) INTO _preco_centavos
        FROM public.appointments a WHERE a.id = _r.appointment_id;

      _valor := 0;
      IF _preco_centavos > 0 THEN
        IF _conta.policy_type = 'FULL' THEN
          _valor := _preco_centavos;
        ELSIF _conta.deposit_type IN ('PERCENTAGE', 'FIXED') AND _conta.deposit_value > 0 THEN
          _valor := CASE _conta.deposit_type
                      WHEN 'PERCENTAGE' THEN round(_preco_centavos * least(_conta.deposit_value, 100) / 100)
                      ELSE round(_conta.deposit_value * 100)
                    END;
          _valor := least(_valor, _preco_centavos);
        END IF;
      END IF;

      IF _valor >= 50 THEN
        UPDATE public.appointments a
           SET payment_hold_until = greatest(coalesce(a.payment_hold_until, now()),
                                             now() + interval '33 minutes')
         WHERE a.id = _r.appointment_id
           AND a.shop_id = _shop_id
           AND a.status = 'pending'
           AND a.created_at = now();   -- segunda guarda: criado nesta transação
      END IF;
    END IF;
  END IF;

  RETURN QUERY SELECT _r.ok, _r.appointment_id, _r.client_id, _r.error;
END;
$fn$;

-- Solta a reserva de um agendamento que a cobrança disse que não vai cobrar
-- online (o cliente paga no local). Trava a linha do agendamento antes de
-- conferir as rodadas: a cobrança grava a rodada e depois a reserva nessa mesma
-- linha (reservarHorario), então uma rodada que nasça depois daqui grava a
-- reserva de novo, e uma que nasceu antes é vista aqui e segura a reserva.
-- Rodada da Stripe aberta, em processamento ou paga: não solta (a varredura
-- fecha a rodada na Stripe antes de liberar o horário).
CREATE OR REPLACE FUNCTION public.brizu_soltar_reserva_sem_cobranca(
  _appointment_id uuid,
  _shop_id uuid,
  _client_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $fn$
DECLARE
  _ag record;
BEGIN
  SELECT a.status, a.payment_hold_until INTO _ag
    FROM public.appointments a
   WHERE a.id = _appointment_id AND a.shop_id = _shop_id AND a.client_id = _client_id
   FOR UPDATE;
  IF NOT FOUND THEN RETURN 'inexistente'; END IF;
  -- rodadas antes da reserva: um pendente sem reserva mas com sessão viva não
  -- pode virar "pague no local". Lista dos status TERMINAIS: status novo conta
  -- como em voo (falha fechada).
  IF EXISTS (
    SELECT 1 FROM public.customer_payments p
     WHERE p.appointment_id = _appointment_id
       AND p.provider = 'STRIPE'
       AND p.status NOT IN ('FAILED', 'EXPIRED', 'CANCELLED', 'REFUNDED')
  ) THEN
    RETURN 'rodada_em_voo';
  END IF;
  IF _ag.status <> 'pending' OR _ag.payment_hold_until IS NULL THEN RETURN 'sem_reserva'; END IF;
  UPDATE public.appointments SET payment_hold_until = NULL WHERE id = _appointment_id;
  RETURN 'solta';
END;
$fn$;

REVOKE ALL ON FUNCTION public.brizu_soltar_reserva_sem_cobranca(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_soltar_reserva_sem_cobranca(uuid, uuid, uuid)
  TO service_role;

COMMENT ON FUNCTION public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text) IS
  'Agendamento público pela web: book_appointment_guest + reserva do horário (payment_hold_until) na mesma transação, quando a loja vai cobrar online. Só service_role.';

REVOKE ALL ON FUNCTION public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text)
  TO service_role;
