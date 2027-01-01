-- Comprovante por e-mail (R62). O pagamento confirmado e o estorno CONFIRMADO (parcial ou total) viram uma
-- linha numa fila, pelo próprio banco: vale para todo caminho que grava o pagamento (webhook, varredura e
-- conferência) e não se perde se o servidor cair depois de gravar. Só o que mudar DEPOIS desta migração entra:
-- pagamento antigo nunca dispara e-mail. A rotina de cobrança (a cada minuto) envia.
-- Quem recebe é quem pagou: a conta que agendou logada (agendado_por, e-mail confirmado); senão o e-mail que a
-- pessoa digitou NAQUELE pagamento (Stripe); senão ninguém. O e-mail da ficha nunca é usado (um convidado pode
-- ter digitado o telefone de outra pessoa). Devolução em dinheiro no balcão fica fora.
-- Desfazer: docs/deploy/rollback/20261124003273-desfaz-comprovante-por-email.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_comprovantes_por_email (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES public.customer_payments (id) ON DELETE CASCADE,
  client_id uuid REFERENCES public.clients (id) ON DELETE CASCADE,
  -- 0 = o comprovante do pagamento; > 0 = atualizado depois de devolver este total
  devolvido_centavos integer NOT NULL DEFAULT 0,
  -- aguardando: só o e-mail do pagador foi guardado; o pagamento ainda não fechou
  estado text NOT NULL DEFAULT 'aguardando' CHECK (estado IN ('aguardando', 'pendente', 'enviado', 'desistido')),
  email_do_pagador text,
  -- a mensagem montada na primeira tentativa: a repetição manda o MESMO corpo (Idempotency-Key)
  mensagem jsonb,
  confirmado_em timestamptz,
  primeira_tentativa_em timestamptz,
  reservado_ate timestamptz,
  motivo text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (payment_id, devolvido_centavos)
);
CREATE INDEX brizu_comprovantes_por_email_pendentes
  ON private.brizu_comprovantes_por_email (confirmado_em) WHERE estado = 'pendente';
CREATE INDEX brizu_comprovantes_por_email_ficha
  ON private.brizu_comprovantes_por_email (client_id);
ALTER TABLE private.brizu_comprovantes_por_email ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_comprovantes_por_email FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_comprovante_enfileirar()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  -- contestação revertida (CHARGEBACK -> PAID) não é pagamento novo
  IF NEW.status = 'PAID'
     AND (TG_OP = 'INSERT' OR OLD.status IN ('PENDING', 'PROCESSING', 'FAILED', 'EXPIRED', 'CANCELLED')) THEN
    INSERT INTO private.brizu_comprovantes_por_email AS f (payment_id, client_id, estado, confirmado_em)
    VALUES (NEW.id, NEW.client_id, 'pendente', now())
    ON CONFLICT (payment_id, devolvido_centavos) DO UPDATE
      SET estado = 'pendente', confirmado_em = now(), client_id = EXCLUDED.client_id
      WHERE f.estado = 'aguardando';
  END IF;
  -- refunded_cents só sobe com o estorno confirmado
  IF TG_OP = 'UPDATE' AND NEW.refunded_cents > COALESCE(OLD.refunded_cents, 0) THEN
    INSERT INTO private.brizu_comprovantes_por_email
      (payment_id, client_id, devolvido_centavos, estado, confirmado_em, email_do_pagador)
    VALUES (NEW.id, NEW.client_id, NEW.refunded_cents, 'pendente', now(),
            (SELECT p.email_do_pagador FROM private.brizu_comprovantes_por_email p
              WHERE p.payment_id = NEW.id AND p.devolvido_centavos = 0))
    ON CONFLICT (payment_id, devolvido_centavos) DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_comprovante_enfileirar() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_brizu_comprovante_enfileirar
  AFTER INSERT OR UPDATE OF status, refunded_cents ON public.customer_payments
  FOR EACH ROW
  WHEN (NEW.provider = 'STRIPE' AND NEW.appointment_id IS NOT NULL)
  EXECUTE FUNCTION private.brizu_comprovante_enfileirar();

CREATE FUNCTION private.brizu_comprovante_email_apagar_na_anonimizacao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  DELETE FROM private.brizu_comprovantes_por_email WHERE client_id = NEW.id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_comprovante_email_apagar_na_anonimizacao() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_brizu_comprovante_email_apagar_na_anonimizacao
  AFTER UPDATE OF anonimizada_em ON public.clients
  FOR EACH ROW
  WHEN (OLD.anonimizada_em IS NULL AND NEW.anonimizada_em IS NOT NULL)
  EXECUTE FUNCTION private.brizu_comprovante_email_apagar_na_anonimizacao();

-- O e-mail digitado no pagamento (Stripe Checkout), guardado ANTES de fechar o pagamento.
CREATE FUNCTION public.brizu_guardar_email_do_pagador(_payment_id uuid, _email text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_email text := lower(btrim(COALESCE(_email, '')));
BEGIN
  IF v_email !~ '^[^@\s,;<>"()]+@[^@\s,;<>"()]+\.[^@\s,;<>"()]+$' OR length(v_email) > 254 THEN
    RETURN;
  END IF;
  INSERT INTO private.brizu_comprovantes_por_email AS f (payment_id, client_id, estado, email_do_pagador)
  SELECT cp.id, cp.client_id, 'aguardando', v_email
    FROM public.customer_payments cp
   WHERE cp.id = _payment_id AND cp.provider = 'STRIPE' AND cp.appointment_id IS NOT NULL
  ON CONFLICT (payment_id, devolvido_centavos) DO UPDATE
    SET email_do_pagador = EXCLUDED.email_do_pagador,
        -- quem tinha desistido só por falta de destinatário volta para a fila
        estado = CASE WHEN f.estado = 'desistido' THEN 'pendente' ELSE f.estado END,
        confirmado_em = CASE WHEN f.estado = 'desistido' THEN pg_catalog.now() ELSE f.confirmado_em END,
        motivo = NULL
    WHERE (f.estado IN ('aguardando', 'pendente') AND f.primeira_tentativa_em IS NULL)
       OR (f.estado = 'desistido' AND f.motivo = 'sem_destinatario');
END;
$$;

-- Reserva por 5 min os próximos a enviar e devolve o que o servidor precisa. Fora do prazo, desiste:
-- depois de tentar, 23 h (a chave de idempotência do provedor vale 24 h); sem tentar, 3 dias.
CREATE FUNCTION public.brizu_comprovantes_a_enviar(_limite integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_lista jsonb;
BEGIN
  -- guarda curta: pagamento que não fechou em 7 dias; e, depois de 180 dias, a linha inteira (o e-mail do
  -- pagador só serve ao comprovante atualizado de uma devolução)
  DELETE FROM private.brizu_comprovantes_por_email f
   WHERE (f.estado = 'aguardando' AND f.created_at < now() - interval '7 days')
      OR (f.estado IN ('enviado', 'desistido') AND f.created_at < now() - interval '180 days');
  UPDATE private.brizu_comprovantes_por_email f
     SET estado = 'desistido', motivo = 'prazo', mensagem = NULL
   WHERE f.estado = 'pendente'
     AND (f.primeira_tentativa_em < now() - interval '23 hours'
          OR (f.primeira_tentativa_em IS NULL AND f.confirmado_em < now() - interval '3 days'))
     AND (f.reservado_ate IS NULL OR f.reservado_ate < now());

  WITH c AS (
    SELECT f.id FROM private.brizu_comprovantes_por_email f
     WHERE f.estado = 'pendente' AND (f.reservado_ate IS NULL OR f.reservado_ate < now())
     ORDER BY f.confirmado_em, f.id
     LIMIT LEAST(GREATEST(COALESCE(_limite, 0), 0), 50)
     FOR UPDATE SKIP LOCKED
  ), r AS (
    UPDATE private.brizu_comprovantes_por_email f
       SET reservado_ate = now() + interval '5 minutes'
      FROM c WHERE f.id = c.id
    RETURNING f.id, f.payment_id, f.devolvido_centavos, f.email_do_pagador, f.mensagem, f.confirmado_em
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', r.id,
           'atualizado', r.devolvido_centavos > 0,
           'mensagem', r.mensagem,
           'destino', COALESCE(
              (SELECT lower(u.email) FROM auth.users u
                WHERE u.id = ap.agendado_por AND u.email_confirmed_at IS NOT NULL
                  AND u.deleted_at IS NULL AND NOT COALESCE(u.is_anonymous, false)),
              r.email_do_pagador),
           -- só o comprovante DESTE pagamento (outro do mesmo horário pode ser de outra pessoa)
           'comprovante', (
              SELECT i FROM jsonb_array_elements(private.brizu_comprovantes_do_atendimento(cp.appointment_id)) i
               WHERE i->>'numero' = upper(left(replace(cp.id::text, '-', ''), 8))
               LIMIT 1)
         ) ORDER BY r.confirmado_em), '[]'::jsonb)
    INTO v_lista
    FROM r
    JOIN public.customer_payments cp ON cp.id = r.payment_id
    JOIN public.appointments ap ON ap.id = cp.appointment_id;
  RETURN v_lista;
END;
$$;

-- 'tentando' grava a mensagem ANTES de chamar o provedor; 'enviado' e 'desistido' encerram.
CREATE FUNCTION public.brizu_registrar_envio_do_comprovante(
  _id uuid, _resultado text, _mensagem jsonb DEFAULT NULL, _motivo text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF _resultado IS NULL OR _resultado NOT IN ('tentando', 'enviado', 'desistido') THEN
    RAISE EXCEPTION 'resultado inválido' USING ERRCODE = '22023';
  END IF;
  UPDATE private.brizu_comprovantes_por_email f SET
    estado = CASE WHEN _resultado = 'tentando' THEN f.estado ELSE _resultado END,
    mensagem = CASE WHEN _resultado = 'tentando' THEN COALESCE(f.mensagem, _mensagem) END,
    primeira_tentativa_em = CASE WHEN _resultado = 'tentando'
                                 THEN COALESCE(f.primeira_tentativa_em, pg_catalog.now())
                                 ELSE f.primeira_tentativa_em END,
    motivo = _motivo
   WHERE f.id = _id AND f.estado = 'pendente';
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_guardar_email_do_pagador(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_guardar_email_do_pagador(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_comprovantes_a_enviar(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_comprovantes_a_enviar(integer) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_registrar_envio_do_comprovante(uuid, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_registrar_envio_do_comprovante(uuid, text, jsonb, text) TO service_role;

DO $$
BEGIN
  IF has_table_privilege('service_role', 'private.brizu_comprovantes_por_email', 'SELECT')
     OR has_function_privilege('authenticated', 'public.brizu_comprovantes_a_enviar(integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_guardar_email_do_pagador(uuid, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões erradas no comprovante por e-mail';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
