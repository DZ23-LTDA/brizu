-- Reserva pelo WhatsApp com a origem na MESMA transação (D6).
--
-- Antes, o agendamento pelo WhatsApp chamava book_appointment_guest e só
-- depois gravava WHATSAPP_BOOKING_CREATED em domain_events, numa segunda
-- chamada. Se essa segunda falhasse e o registro de idempotência (24 h)
-- expirasse, uma repetição tardia com profissional "qualquer" não achava a
-- reserva e podia criar outra. Agora as duas coisas acontecem juntas: se o
-- marcador não puder ser gravado, a reserva inteira é desfeita.
--
-- book_appointment_guest não muda (web, PWA e os demais canais seguem iguais);
-- esta função a chama na mesma transação e acrescenta o marcador. Repetição
-- idempotente (a guest devolve a reserva já gravada) também repõe o marcador,
-- se faltava: ON CONFLICT no índice único da migração 20261124001440.
-- Nada além do marcador é escrito (o status/source da reserva não muda, para
-- não acionar os gatilhos de UPDATE de appointments).

-- Trava de transição (falha fechada). O formato antigo (chave
-- 'wa-<conversa>-<AAAA-MM-DD>-<HH:MM>' e marcador gravado à parte) nunca
-- recebeu mensagem real: o webhook da Meta do Brizu ainda não foi validado e
-- o app não está publicado. Se, ainda assim, esta migração encontrar vestígio
-- dele, PARA o deploy: reconciliar exige revisão humana (a chave sozinha não
-- prova a origem — outro canal pode enviar uma chave com o mesmo prefixo — e
-- chaves expiradas podem já ter sido apagadas). Só na primeira aplicação
-- (função ainda inexistente): depois, o próprio fluxo novo grava pedidos.
DO $trava$
DECLARE
  _chaves bigint;
  _eventos bigint;
BEGIN
  IF to_regproc('public.book_appointment_whatsapp') IS NOT NULL THEN
    RETURN;
  END IF;
  SELECT count(*) INTO _chaves
    FROM public.idempotency_keys
   WHERE key ~ '^wa-.+-\d{4}-\d{2}-\d{2}-\d{2}:\d{2}$';
  SELECT count(*) INTO _eventos
    FROM public.domain_events
   WHERE event_type IN (
     'WHATSAPP_BOOKING_REQUESTED'::public.domain_event_type,
     'WHATSAPP_BOOKING_CREATED'::public.domain_event_type
   );
  IF _chaves > 0 OR _eventos > 0 THEN
    RAISE EXCEPTION 'reservas do WhatsApp no formato antigo: % chave(s), % evento(s)', _chaves, _eventos
      USING ERRCODE = 'P0001',
            HINT = 'Reconciliar à mão (ver PLANO-BRIZU.md, D6) antes de aplicar 20261124001450.';
  END IF;
END
$trava$;

CREATE OR REPLACE FUNCTION public.book_appointment_whatsapp(
  _shop_id uuid,
  _professional_id uuid,
  _service_id uuid,
  _starts_at timestamp with time zone,
  _ends_at timestamp with time zone,
  _guest_name text,
  _guest_phone text,
  _conversation_id text,
  _guest_email text DEFAULT NULL::text,
  _notes text DEFAULT NULL::text,
  _idempotency_key text DEFAULT NULL::text,
  _correlation_id uuid DEFAULT NULL::uuid,
  _request_id uuid DEFAULT NULL::uuid
)
 RETURNS TABLE(ok boolean, appointment_id uuid, client_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _r record;
  _ag record;
BEGIN
  IF _conversation_id IS NULL OR length(trim(_conversation_id)) = 0 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'conversation_id_required'::text;
    RETURN;
  END IF;

  SELECT * INTO _r
  -- parâmetros nomeados: uma troca de ordem nunca grava um valor no campo errado
  FROM public.book_appointment_guest(
    _shop_id => _shop_id,
    _professional_id => _professional_id,
    _service_id => _service_id,
    _starts_at => _starts_at,
    _ends_at => _ends_at,
    _guest_name => _guest_name,
    _guest_phone => _guest_phone,
    _guest_email => _guest_email,
    _notes => _notes,
    _idempotency_key => _idempotency_key
  );

  IF coalesce(_r.ok, false) AND _r.appointment_id IS NOT NULL THEN
    -- dados da própria reserva gravada (numa repetição, a original)
    SELECT a.shop_id, a.professional_id, a.service_id, a.starts_at, a.ends_at
      INTO _ag
      FROM public.appointments a
     WHERE a.id = _r.appointment_id
       AND a.shop_id = _shop_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'whatsapp_booking_marker_without_appointment'
        USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.domain_events (
      tenant_id, aggregate_type, aggregate_id, event_type, source,
      correlation_id, request_id, idempotency_key, payload
    ) VALUES (
      _shop_id,
      'appointment',
      _r.appointment_id,
      'WHATSAPP_BOOKING_CREATED'::public.domain_event_type,
      'whatsapp',
      _correlation_id,
      _request_id,
      _idempotency_key,
      jsonb_build_object(
        'appointment_id', _r.appointment_id,
        'shop_id', _ag.shop_id,
        'professional_id', _ag.professional_id,
        'service_id', _ag.service_id,
        'starts_at', _ag.starts_at,
        'ends_at', _ag.ends_at,
        -- forma canônica (a mesma que a checagem durável procura)
        'conversation_id', trim(_conversation_id)
      )
    )
    ON CONFLICT (aggregate_id, event_type)
      WHERE event_type = 'WHATSAPP_BOOKING_CREATED'::public.domain_event_type
      DO NOTHING;
  END IF;

  RETURN QUERY SELECT _r.ok, _r.appointment_id, _r.client_id, _r.error;
END;
$function$;

REVOKE ALL ON FUNCTION public.book_appointment_whatsapp(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text, text, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_whatsapp(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text, text, uuid, uuid
) TO service_role;

COMMENT ON FUNCTION public.book_appointment_whatsapp(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text, text, uuid, uuid
) IS 'Reserva pelo WhatsApp: book_appointment_guest + marcador WHATSAPP_BOOKING_CREATED na mesma transação.';

-- A checagem durável do WhatsApp (whatsapp-booking.server.ts, reservaDaConversa)
-- procura os marcadores de UMA conversa por loja, do mais recente ao mais
-- antigo. Índice parcial só desses marcadores, para a busca não varrer a tabela.
-- Deploy: o CREATE INDEX comum bloqueia escritas em domain_events enquanto
-- constrói. Com a tabela pequena (Brizu ainda sem tráfego) leva milissegundos;
-- lock_timeout faz a migração falhar rápido em vez de enfileirar as reservas
-- atrás do lock. Com a tabela grande: criar ANTES, fora de transação, com
-- CREATE INDEX CONCURRENTLY (mesmo nome e definição) — o IF NOT EXISTS pula.
-- SET + RESET (vale dentro e fora de transação)
SET lock_timeout = '5s';
CREATE INDEX IF NOT EXISTS domain_events_whatsapp_origem_conversa_idx
  ON public.domain_events (tenant_id, (payload ->> 'conversation_id'), created_at DESC, id DESC)
  WHERE event_type = 'WHATSAPP_BOOKING_CREATED'::public.domain_event_type;
RESET lock_timeout;
