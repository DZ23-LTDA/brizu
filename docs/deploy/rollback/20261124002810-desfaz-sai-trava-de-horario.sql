-- Desfaz 20261124002810 (sai a trava temporária de horário).
-- Recria as quatro funções com o corpo, a assinatura, o dono (postgres) e as
-- permissões de antes (definições tiradas com pg_get_functiondef do banco montado só
-- com as migrações). hold_slot volta a ficar liberada a authenticated. A tabela não
-- foi mexida pela 2810.
-- Rodar como postgres. No mesmo deploy: reverter o commit da 2810 (tira o arquivo da
-- migração e a versão da lista do passo 0 do pré-voo e devolve as quatro ao roteiro
-- de ACL do corte).

BEGIN;

-- o dono das funções (SECURITY DEFINER) é quem as cria: tem de ser postgres
DO $$
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'rode este rollback como postgres (é o dono das funções), não como %', current_user;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.hold_slot(_shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _ttl_seconds integer DEFAULT 90)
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

  PERFORM private.trava_profissional(_professional_id);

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
END; $function$
;
CREATE OR REPLACE FUNCTION public.hold_slot_guest(_shop_id uuid, _professional_id uuid, _service_id uuid, _visitor_key uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _ttl_seconds integer DEFAULT 90)
 RETURNS TABLE(ok boolean, hold_id uuid, expires_at timestamp with time zone, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _hold_id UUID;
  _exp TIMESTAMPTZ;
  _ttl INTEGER := GREATEST(15, LEAST(600, COALESCE(_ttl_seconds, 90)));
  _active INTEGER;
  MAX_ACTIVE_HOLDS CONSTANT INTEGER := 3;
BEGIN
  -- So o backend. O visitante nunca fala com esta funcao diretamente.
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'forbidden: hold_slot_guest e exclusiva do backend'
      USING ERRCODE = '42501';
  END IF;

  IF _visitor_key IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'visitor_key_required'; RETURN;
  END IF;
  IF _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'invalid_time'; RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.professionals p
     WHERE p.id = _professional_id AND p.shop_id = _shop_id AND p.active = true
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'invalid_professional'; RETURN;
  END IF;

  -- Visitante nunca e membro: agenda publica fechada significa fechada.
  IF NOT public.shop_is_bookable(_shop_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::timestamptz, 'bookings_closed'; RETURN;
  END IF;

  PERFORM private.trava_profissional(_professional_id);

  SELECT count(*) INTO _active
    FROM public.appointment_holds h
   WHERE h.held_by = _visitor_key
     AND h.expires_at > now()
     AND NOT (h.professional_id = _professional_id
              AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)'));

  IF _active >= MAX_ACTIVE_HOLDS THEN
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
       AND h.held_by <> _visitor_key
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
     AND h.held_by = _visitor_key
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)');

  INSERT INTO public.appointment_holds
    (shop_id, professional_id, service_id, client_id, held_by, starts_at, ends_at, expires_at)
  VALUES
    (_shop_id, _professional_id, _service_id, NULL, _visitor_key, _starts_at, _ends_at, _exp)
  RETURNING id INTO _hold_id;

  RETURN QUERY SELECT true, _hold_id, _exp, NULL::text;
END; $function$
;
CREATE OR REPLACE FUNCTION public.release_hold(_hold_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _uid UUID := auth.uid();
BEGIN
  IF _uid IS NULL THEN RETURN false; END IF;
  DELETE FROM public.appointment_holds
   WHERE id = _hold_id AND held_by = _uid;
  RETURN FOUND;
END; $function$
;
CREATE OR REPLACE FUNCTION public.release_hold_guest(_hold_id uuid, _visitor_key uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'forbidden: release_hold_guest e exclusiva do backend'
      USING ERRCODE = '42501';
  END IF;
  IF _hold_id IS NULL OR _visitor_key IS NULL THEN RETURN false; END IF;
  DELETE FROM public.appointment_holds
   WHERE id = _hold_id AND held_by = _visitor_key;
  RETURN FOUND;
END; $function$
;

REVOKE ALL ON FUNCTION public.hold_slot(uuid, uuid, uuid, uuid, timestamptz, timestamptz, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hold_slot(uuid, uuid, uuid, uuid, timestamptz, timestamptz, integer) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.hold_slot_guest(uuid, uuid, uuid, uuid, timestamptz, timestamptz, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hold_slot_guest(uuid, uuid, uuid, uuid, timestamptz, timestamptz, integer) TO service_role;
REVOKE ALL ON FUNCTION public.release_hold(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_hold(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.release_hold_guest(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_hold_guest(uuid, uuid) TO service_role;

DO $desfazer$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002810';
  END IF;
END
$desfazer$;

COMMIT;
