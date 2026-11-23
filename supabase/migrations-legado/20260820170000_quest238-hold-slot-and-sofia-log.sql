-- Migration 238: duas funcoes com problema, uma de abuso e uma quebrada.
--
-- [1] hold_slot — squatting de agenda.
--     A funcao so exige estar logado. Nao verifica se o profissional pertence a
--     loja informada, se a loja aceita agendamento publico, nem quantas travas
--     o mesmo usuario ja tem em pe. Provado no ensaio, com um usuario sem
--     nenhum vinculo com a loja alvo:
--
--       20 de 20 travas de 10 minutos (TTL maximo) criadas na agenda do
--       profissional da loja B -> 20 travas ativas simultaneas.
--
--     E pior, com `_shop_id` trocado a chamada tambem passa (`ok=true`): a
--     trava BLOQUEIA a agenda da loja B (o bloqueio olha professional_id) mas e
--     GRAVADA com o shop_id da loja A, corrompendo a atribuicao de tenant da
--     linha. E a RLS de `appointment_holds` e `held_by = uid()`, ou seja, so o
--     autor enxerga: a loja alvo nao tem por onde ver nem limpar o que esta
--     travando a propria agenda.
--
--     Custo do ataque: uma conta gratuita e um laco. Agenda de concorrente
--     inteira indisponivel, renovavel a cada 10 minutos.
--
-- [2] sofia_log_action — quebrada desde que foi criada.
--     Insere `status = 'logged'`, mas o CHECK de sofia_actions so aceita
--     pending/executing/succeeded/failed/canceled. E o unico chamador
--     (`sofia-barber.server.ts`) passa `_kind = 'chat_reply'`, que tambem nao
--     esta no CHECK de `kind`. As duas violacoes abortam a chamada:
--
--       ERROR: new row for relation "sofia_actions" violates check constraint
--              "sofia_actions_kind_check"
--
--     E o chamador engole o erro com `.then(() => {}, () => {})`. Ou seja: a
--     telemetria conversacional da Sofia nunca gravou uma linha sequer.

-- ============================================================
-- [1] hold_slot
-- ============================================================
-- Teto de travas simultaneas por usuario. O assistente de agendamento usa uma
-- de cada vez; 3 deixa folga para o usuario voltar e trocar de horario sem
-- esperar o TTL, e ainda assim tira o laco de 20 do atacante.
CREATE OR REPLACE FUNCTION public.hold_slot(
  _shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid,
  _starts_at timestamp with time zone, _ends_at timestamp with time zone,
  _ttl_seconds integer DEFAULT 90
)
RETURNS TABLE(ok boolean, hold_id uuid, expires_at timestamp with time zone, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid UUID := auth.uid();
  _hold_id UUID;
  _exp TIMESTAMPTZ;
  _ttl INTEGER := GREATEST(15, LEAST(600, COALESCE(_ttl_seconds, 90)));
  _active INTEGER;
  MAX_ACTIVE_HOLDS CONSTANT INTEGER := 3;
BEGIN
  IF _uid IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'not_authenticated'; RETURN;
  END IF;
  IF _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'invalid_time'; RETURN;
  END IF;

  -- O profissional tem de ser desta loja, e estar ativo. Sem isto, a trava
  -- bloqueia a agenda de um tenant e fica contabilizada em outro.
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals p
     WHERE p.id = _professional_id
       AND p.shop_id = _shop_id
       AND p.active = true
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'invalid_professional'; RETURN;
  END IF;

  -- E a loja tem de estar aberta a agendamento. Membro da loja segue podendo
  -- travar horario mesmo com a agenda publica fechada (uso interno de balcao).
  IF NOT public.shop_is_bookable(_shop_id)
     AND NOT public.is_shop_member(_shop_id, _uid) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'bookings_closed'; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_professional_id::text, 0));

  -- Teto por usuario, contando so o que ainda esta em pe e nao sera substituido
  -- pela propria chamada (o DELETE mais abaixo libera as travas sobrepostas).
  SELECT count(*) INTO _active
    FROM public.appointment_holds h
   WHERE h.held_by = _uid
     AND h.expires_at > now()
     AND NOT (h.professional_id = _professional_id
              AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)'));

  IF _active >= MAX_ACTIVE_HOLDS AND NOT public.is_shop_member(_shop_id, _uid) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'too_many_holds'; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'slot_taken'; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointment_holds h
    WHERE h.professional_id = _professional_id
      AND h.expires_at > now()
      AND h.held_by <> _uid
      AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'slot_held'; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id
      AND (professional_id IS NULL OR professional_id = _professional_id)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'blocked'; RETURN;
  END IF;

  _exp := now() + make_interval(secs => _ttl);

  DELETE FROM public.appointment_holds h
   WHERE h.professional_id = _professional_id
     AND h.held_by = _uid
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)');

  INSERT INTO public.appointment_holds
    (shop_id, professional_id, service_id, client_id, held_by, starts_at, ends_at, expires_at)
  VALUES
    (_shop_id, _professional_id, _service_id, _client_id, _uid, _starts_at, _ends_at, _exp)
  RETURNING id INTO _hold_id;

  RETURN QUERY SELECT true, _hold_id, _exp, NULL::text;
END; $function$;

-- anon nunca passa da primeira checagem; o grant so existia por inercia.
REVOKE ALL ON FUNCTION public.hold_slot(uuid,uuid,uuid,uuid,timestamptz,timestamptz,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hold_slot(uuid,uuid,uuid,uuid,timestamptz,timestamptz,integer) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.release_hold(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_hold(uuid) TO authenticated, service_role;

-- ============================================================
-- [2] sofia_log_action
-- ============================================================
-- 'chat_reply' entra no vocabulario: e o que o unico chamador de fato registra.
ALTER TABLE public.sofia_actions DROP CONSTRAINT IF EXISTS sofia_actions_kind_check;
ALTER TABLE public.sofia_actions ADD CONSTRAINT sofia_actions_kind_check
  CHECK (kind = ANY (ARRAY[
    'campaign_dormant','campaign_at_risk','campaign_birthday','campaign_low_occupancy',
    'custom','appointment_create','appointment_update','appointment_cancel',
    'appointment_reschedule','chat_reply'
  ]));

CREATE OR REPLACE FUNCTION public.sofia_log_action(_shop_id uuid, _kind text, _payload jsonb DEFAULT '{}'::jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  new_id uuid;
  _allowed CONSTANT text[] := ARRAY[
    'campaign_dormant','campaign_at_risk','campaign_birthday','campaign_low_occupancy',
    'custom','appointment_create','appointment_update','appointment_cancel',
    'appointment_reschedule','chat_reply'
  ];
  _k text := coalesce(_kind, 'custom');
  _p jsonb := coalesce(_payload, '{}'::jsonb);
BEGIN
  -- Telemetria nao pode derrubar o fluxo por causa de um kind novo: o que nao
  -- estiver no vocabulario vira 'custom' e o valor original fica no payload.
  IF NOT (_k = ANY (_allowed)) THEN
    _p := _p || jsonb_build_object('original_kind', _k);
    _k := 'custom';
  END IF;

  -- 'logged' nunca existiu no CHECK de status. A acao ja aconteceu quando e
  -- registrada aqui, entao o estado correto do vocabulario e 'succeeded'.
  INSERT INTO public.sofia_actions (shop_id, kind, title, payload, status)
  VALUES (_shop_id, _k, _k, _p, 'succeeded')
  RETURNING id INTO new_id;

  RETURN new_id;
END;
$function$;
