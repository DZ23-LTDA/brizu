-- Desfaz 20261124003156 (devolução no livro e valor retido). Primeiro o app volta, depois este arquivo.
-- Os lançamentos ficam: as devoluções viram despesa comum da categoria "Devoluções", o retido segue como receita,
-- e o que saiu do livro continua em brizu_historico_do_livro. Depois disto, uma devolução nova volta a não aparecer
-- no Financeiro e a cobrança da falta volta a não descontar o sinal. Faltas já registradas mantêm o valor cobrado.
-- Conclua antes as devoluções pedidas em "Cancelar e devolver": a varredura antiga fecha a reserva sem resposta.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY IF EXISTS "customer_payments: dona e socia leem" ON public.customer_payments;
DROP POLICY IF EXISTS "customer_payments: primary owner read" ON public.customer_payments;
CREATE POLICY "customer_payments: primary owner read" ON public.customer_payments
  FOR SELECT TO authenticated USING (public.is_shop_primary_owner(shop_id, auth.uid()));
DROP POLICY IF EXISTS "customer_payment_refunds: dona e socia leem" ON public.customer_payment_refunds;
DROP POLICY IF EXISTS "customer_payment_refunds: primary owner read" ON public.customer_payment_refunds;
CREATE POLICY "customer_payment_refunds: primary owner read" ON public.customer_payment_refunds
  FOR SELECT TO authenticated USING (public.is_shop_primary_owner(shop_id, auth.uid()));

DROP FUNCTION IF EXISTS public.brizu_ficar_com_o_valor(uuid);
DROP FUNCTION IF EXISTS public.brizu_devolucoes_que_falharam(uuid);
DROP FUNCTION IF EXISTS private.brizu_online_fora_do_livro(uuid);
DROP INDEX IF EXISTS public.customer_payment_refunds_falhas_idx;
DROP FUNCTION IF EXISTS public.brizu_cancelar_e_devolver(uuid, uuid, integer);
DROP FUNCTION IF EXISTS public.brizu_sinal_do_atendimento(uuid);
DROP TRIGGER IF EXISTS brizu_devolucoes_saem_com_a_receita ON public.finance_entries;
DROP TRIGGER IF EXISTS brizu_devolucoes_saem_com_a_comanda ON public.finance_entries;
DROP FUNCTION IF EXISTS private.brizu_devolucoes_saem_com_a_receita();
DROP TRIGGER IF EXISTS brizu_valor_retido_segue_o_atendimento ON public.appointments;
DROP FUNCTION IF EXISTS private.brizu_valor_retido_segue_o_atendimento();

-- a comanda do cancelado volta a ficar presa a ele, com o serviço, quando tem outro item. As que já foram soltas
-- continuam avulsas: o vínculo desfeito não é guardado
CREATE OR REPLACE FUNCTION private.brizu_comanda_sai_com_o_atendimento() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  UPDATE public.comandas AS c
     SET status = 'canceled', closed_at = statement_timestamp(), updated_at = statement_timestamp()
   WHERE c.appointment_id = NEW.id
     AND c.status = 'open'
     AND NOT EXISTS (SELECT 1 FROM public.comanda_items AS i
                      WHERE i.comanda_id = c.id
                        AND (i.kind <> 'service' OR i.service_id IS DISTINCT FROM NEW.service_id));
  RETURN NULL;
END;
$$;
DROP FUNCTION IF EXISTS private.brizu_soltar_comanda(uuid, uuid);
CREATE OR REPLACE FUNCTION private.brizu_comanda_do_atendimento_coerente() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF NEW.appointment_id IS NULL THEN
    IF TG_OP = 'UPDATE' AND OLD.appointment_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.appointments AS a WHERE a.id = OLD.appointment_id) THEN
      RAISE EXCEPTION 'vinculo_da_comanda_nao_muda' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.appointment_id IS DISTINCT FROM OLD.appointment_id THEN
    RAISE EXCEPTION 'vinculo_da_comanda_nao_muda' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.appointments AS a
                  WHERE a.id = NEW.appointment_id AND a.shop_id = NEW.shop_id) THEN
    RAISE EXCEPTION 'atendimento_de_outra_loja' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_aplicar_estorno(_refund_id uuid, _stripe_refund_id text, _stripe_status text, _amount_cents integer, _failure_reason text, _payment_intent text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r public.customer_payment_refunds%ROWTYPE;
  p public.customer_payments%ROWTYPE;
  novo text;
  total integer;
  recalcula boolean;
BEGIN
  SELECT * INTO r FROM public.customer_payment_refunds WHERE customer_payment_refunds.id = _refund_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'REFUND_NOT_FOUND';
  END IF;
  -- mesma ordem de trava da reserva (pagamento, depois estorno): sem deadlock
  SELECT * INTO p FROM public.customer_payments WHERE customer_payments.id = r.payment_id FOR UPDATE;
  SELECT * INTO r FROM public.customer_payment_refunds WHERE customer_payment_refunds.id = _refund_id FOR UPDATE;

  IF _payment_intent IS NOT NULL AND _payment_intent IS DISTINCT FROM p.provider_payment_id THEN
    RAISE EXCEPTION 'REFUND_PAYMENT_INTENT_MISMATCH';
  END IF;
  IF _stripe_status <> 'nao_criado' AND _payment_intent IS NULL THEN
    -- estado vindo da Stripe tem de dizer de qual cobrança é
    RAISE EXCEPTION 'REFUND_PAYMENT_INTENT_MISMATCH';
  END IF;
  IF _stripe_refund_id IS NOT NULL AND r.stripe_refund_id IS NOT NULL
     AND r.stripe_refund_id <> _stripe_refund_id THEN
    RAISE EXCEPTION 'REFUND_STRIPE_ID_MISMATCH';
  END IF;
  IF _amount_cents IS NOT NULL AND _amount_cents <> r.amount_cents THEN
    RAISE EXCEPTION 'REFUND_AMOUNT_MISMATCH';
  END IF;

  novo := CASE _stripe_status
    WHEN 'succeeded' THEN 'SUCCEEDED'
    WHEN 'failed' THEN 'FAILED'
    WHEN 'canceled' THEN 'CANCELED'
    WHEN 'nao_criado' THEN 'FAILED'
    WHEN 'pending' THEN 'PENDING'
    WHEN 'requires_action' THEN 'PENDING'
    ELSE NULL
  END;
  IF novo IS NULL THEN
    RETURN r.status; -- estado desconhecido: nada muda
  END IF;

  -- 'nao_criado' só fecha reserva que nunca chegou à Stripe
  IF _stripe_status = 'nao_criado' AND (r.status <> 'RESERVED' OR r.stripe_refund_id IS NOT NULL) THEN
    RETURN r.status;
  END IF;

  recalcula := p.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED');

  IF novo = 'SUCCEEDED' THEN
    IF r.status = 'SUCCEEDED' THEN
      RETURN r.status;
    END IF;
    IF r.status IN ('FAILED', 'CANCELED') AND r.stripe_refund_id IS NOT NULL THEN
      -- fechado pela própria Stripe: ela não confirma estorno que deu como falho
      RETURN r.status;
    END IF;
    -- RESERVED/PENDING, ou reserva fechada como 'nao_criado' que a Stripe acabou
    -- criando (chamada que demorou): o dinheiro saiu, conta se couber no saldo
    total := p.refunded_cents + r.amount_cents;
    IF total > p.amount_cents THEN
      RAISE EXCEPTION 'REFUND_OVER_BALANCE';
    END IF;
    UPDATE public.customer_payments
       SET refunded_cents = total,
           status = CASE
             WHEN NOT recalcula THEN customer_payments.status
             WHEN total >= p.amount_cents THEN 'REFUNDED'
             ELSE 'PARTIALLY_REFUNDED'
           END,
           updated_at = now()
     WHERE customer_payments.id = p.id;
  ELSIF novo IN ('FAILED', 'CANCELED') THEN
    IF r.status IN ('FAILED', 'CANCELED') THEN
      RETURN r.status;
    END IF;
    IF r.status = 'SUCCEEDED' THEN
      -- falhou DEPOIS de confirmado: o dinheiro voltou ao saldo da cobrança
      total := GREATEST(p.refunded_cents - r.amount_cents, 0);
      UPDATE public.customer_payments
         SET refunded_cents = total,
             status = CASE
               WHEN NOT recalcula THEN customer_payments.status
               WHEN total = 0 THEN 'PAID'
               ELSE 'PARTIALLY_REFUNDED'
             END,
             updated_at = now()
       WHERE customer_payments.id = p.id;
    END IF;
  ELSE
    -- PENDING. Reserva fechada como 'nao_criado' (FAILED/CANCELED sem id da
    -- Stripe) que a Stripe acabou criando: o dinheiro está saindo, então ela
    -- REABRE como PENDING e volta a segurar o saldo, se ainda couber; senão,
    -- REFUND_OVER_BALANCE (alerta). Sem isto, o id ficava gravado numa reserva
    -- FAILED e o 'succeeded' seguinte era ignorado: estorno fora do livro.
    IF r.status IN ('FAILED', 'CANCELED') AND r.stripe_refund_id IS NULL THEN
      SELECT COALESCE(SUM(x.amount_cents), 0) INTO total
        FROM public.customer_payment_refunds x
       WHERE x.payment_id = p.id AND x.status IN ('RESERVED', 'PENDING');
      IF p.refunded_cents + total + r.amount_cents > p.amount_cents THEN
        RAISE EXCEPTION 'REFUND_OVER_BALANCE';
      END IF;
      -- segue para a gravação de PENDING abaixo
    ELSIF r.status <> 'RESERVED' THEN
      UPDATE public.customer_payment_refunds
         SET stripe_refund_id = COALESCE(customer_payment_refunds.stripe_refund_id, _stripe_refund_id),
             updated_at = now()
       WHERE customer_payment_refunds.id = r.id AND customer_payment_refunds.stripe_refund_id IS NULL;
      RETURN r.status;
    END IF;
  END IF;

  UPDATE public.customer_payment_refunds
     SET status = novo,
         stripe_refund_id = COALESCE(customer_payment_refunds.stripe_refund_id, _stripe_refund_id),
         failure_reason = CASE WHEN novo IN ('FAILED', 'CANCELED') THEN _failure_reason ELSE NULL END,
         updated_at = now()
   WHERE customer_payment_refunds.id = r.id;
  RETURN novo;
END;
$function$;

CREATE OR REPLACE FUNCTION public.brizu_gravar_evento_de_falta(_appointment_id uuid, _service_value numeric, _charge_percent integer, _charge_amount numeric, _reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _apt record;
  _evt record;
  _tem_evento boolean;
  _id uuid;
  _percent_agora integer;
BEGIN
  IF _charge_amount IS NULL OR _charge_amount < 0 OR _charge_percent IS NULL
     OR _charge_percent < 0 OR _service_value IS NULL OR _service_value < 0 THEN
    RAISE EXCEPTION 'valores da falta inválidos' USING ERRCODE = '22023';
  END IF;

  SELECT a.id, a.shop_id, a.client_id, a.professional_id, a.service_id, a.starts_at, a.status,
         a.price
    INTO _apt
    FROM public.appointments a
   WHERE a.id = _appointment_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;

  SELECT e.id, e.charge_amount, e.charge_percent, e.desfeita_em, e.motivo_desfeita, e.notes
    INTO _evt
    FROM public.barber_no_show_events e
   WHERE e.appointment_id = _apt.id
   FOR UPDATE;
  _tem_evento := FOUND;

  -- já registrada (não desfeita): devolve o valor GRAVADO
  IF _tem_evento AND _evt.desfeita_em IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'event_id', _evt.id, 'ja_registrada', true,
      'charge_amount', _evt.charge_amount, 'charge_percent', _evt.charge_percent);
  END IF;

  -- só grava para atendimento que ESTÁ em falta (lido com a trava)
  IF _apt.status <> 'no_show' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ESTA_EM_FALTA');
  END IF;

  -- compara-e-troca do VALOR: preço (atendimento travado) e política (FOR SHARE,
  -- com a trava consultiva da loja que também serializa a criação da primeira
  -- política) relidos aqui; se mudaram desde a leitura do chamador, VALOR_MUDOU
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-politica-falta:' || _apt.shop_id::text, 0));
  SELECT CASE WHEN p.enabled THEN coalesce(p.no_show_percent, 0) ELSE 0 END
    INTO _percent_agora
    FROM public.barber_cancellation_policies p
   WHERE p.shop_id = _apt.shop_id
   FOR SHARE;
  IF NOT FOUND THEN
    _percent_agora := 0;
  END IF;
  IF coalesce(_apt.price, 0) <> _service_value OR _percent_agora <> _charge_percent THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_MUDOU');
  END IF;
  -- o valor também é conferido, pela regra única
  IF _charge_amount <> public.brizu_valor_da_falta(_service_value, _charge_percent) THEN
    RAISE EXCEPTION 'valor da falta não confere com preço x percentual' USING ERRCODE = '22023';
  END IF;

  IF _tem_evento THEN
    -- falta desfeita e marcada de novo: reabre a MESMA linha (índice único), com o
    -- valor de agora; o registro do desfazer vai para notes
    PERFORM set_config('brizu.desfazendo_falta', 'on', true);
    UPDATE public.barber_no_show_events
       SET charge_status = 'registered',
           service_value = _service_value,
           charge_percent = _charge_percent,
           charge_amount = _charge_amount,
           scheduled_at = _apt.starts_at,
           reason = _reason,
           notes = concat_ws(E'\n', nullif(_evt.notes, ''),
                     'Falta desfeita em ' || _evt.desfeita_em::text || ': '
                     || coalesce(_evt.motivo_desfeita, '')),
           desfeita_em = NULL,
           desfeita_por = NULL,
           motivo_desfeita = NULL,
           stripe_error = NULL,
           updated_at = now()
     WHERE id = _evt.id;
    PERFORM set_config('brizu.desfazendo_falta', '', true);
    _id := _evt.id;
  ELSE
    INSERT INTO public.barber_no_show_events (
      shop_id, appointment_id, client_id, professional_id, service_id, scheduled_at,
      service_value, charge_percent, charge_amount, charge_status, reason
    ) VALUES (
      _apt.shop_id, _apt.id, _apt.client_id, _apt.professional_id, _apt.service_id,
      _apt.starts_at, _service_value, _charge_percent, _charge_amount, 'registered', _reason
    )
    RETURNING id INTO _id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'event_id', _id, 'ja_registrada', false,
    'charge_amount', _charge_amount, 'charge_percent', _charge_percent);
END;
$function$;

CREATE OR REPLACE FUNCTION public.brizu_referencia_externa_so_servidor()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.brizu_receita_do_atendimento_so_servidor()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  IF NEW.appointment_id IS NOT NULL AND current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'appointment_id_so_pelo_atendimento' USING ERRCODE = '42501',
      DETAIL = 'o vínculo com o atendimento é gravado só pela conclusão e pelo fechamento da comanda';
  END IF;
  IF NEW.pago_online_cents <> 0 AND current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'pago_online_so_pelo_atendimento' USING ERRCODE = '42501',
      DETAIL = 'a parte paga online é gravada só pela conclusão e pelo fechamento da comanda';
  END IF;
  RETURN NEW;
END;
$function$;

DROP FUNCTION IF EXISTS private.brizu_acertar_devolucoes(uuid, uuid);
DROP FUNCTION IF EXISTS private.brizu_mantido_no_livro(uuid);
DROP FUNCTION IF EXISTS private.brizu_online_com_a_loja(uuid);
DROP FUNCTION IF EXISTS private.brizu_reter_pago_online(uuid);
DROP FUNCTION IF EXISTS private.brizu_categoria_do_livro(uuid, text, text, text);
DROP FUNCTION IF EXISTS private.brizu_tirar_do_livro(uuid, uuid, uuid, integer, text);

ALTER TABLE public.brizu_historico_do_livro DROP CONSTRAINT IF EXISTS brizu_historico_do_livro_motivo_check;
-- com rastro dos motivos novos, a regra antiga vale só para as linhas que vierem
DO $motivos$
BEGIN
  ALTER TABLE public.brizu_historico_do_livro ADD CONSTRAINT brizu_historico_do_livro_motivo_check
    CHECK (motivo IN ('comanda_assumiu', 'desconto_total')) NOT VALID;
  IF NOT EXISTS (SELECT 1 FROM public.brizu_historico_do_livro WHERE motivo NOT IN ('comanda_assumiu', 'desconto_total')) THEN
    ALTER TABLE public.brizu_historico_do_livro VALIDATE CONSTRAINT brizu_historico_do_livro_motivo_check;
  END IF;
END;
$motivos$;
ALTER TABLE public.barber_no_show_events DROP COLUMN IF EXISTS sinal_retido_cents;
DROP INDEX IF EXISTS public.finance_entries_devolve_receita_idx;
ALTER TABLE public.finance_entries DROP CONSTRAINT IF EXISTS finance_entries_so_despesa_devolve;
ALTER TABLE public.finance_entries DROP COLUMN IF EXISTS devolve_receita_id;

ALTER TABLE public.customer_payment_refunds DROP COLUMN IF EXISTS conferida_em, DROP COLUMN IF EXISTS conferida_por;

COMMIT;
