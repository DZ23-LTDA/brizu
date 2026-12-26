-- Rollback da 20261124002450 (a Sofia numa loja somente leitura recebe
-- 'shop_read_only').
-- Ordem: este SQL pode ir antes ou depois do app. O app só ganhou um ramo a
-- mais para 'shop_read_only'; sem a migração, a Sofia volta a receber
-- 'internal_error' numa loja somente leitura, como antes.
-- O que volta: book_appointment_admin e reschedule_appointment_safe com os
-- corpos da 20261124002370, o estado imediatamente anterior (que já traz as
-- conferências de reserva de pagamento, Google e expediente): sem a checagem
-- cedo do plano e sem a tradução de 'plan_no_agenda'.
-- O que fica de propósito: a conferência de service_role fechada na dúvida
-- (sem claims é falso; a antiga, com o nulo, pulava a conferência de vínculo).
-- O que NÃO muda: a garantia do banco. O gatilho brizu_agenda_exige_plano
-- (20261124001340) segue barrando a marcação e a remarcação numa loja sem o
-- recurso agenda. Assinaturas, EXECUTE e COMMENT continuam iguais
-- (CREATE OR REPLACE).
BEGIN;
CREATE OR REPLACE FUNCTION public.book_appointment_admin(_shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _price numeric, _notes text DEFAULT NULL::text, _confirmar_google boolean DEFAULT false, _confirmar_expediente boolean DEFAULT false)
 RETURNS TABLE(ok boolean, appointment_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _id uuid;
  _hold_ate timestamptz;
BEGIN

-- DZ23 TENANT AUTHZ (migration 232) --
IF coalesce(auth.role(), '') <> 'service_role'
   AND NOT (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid())) THEN
  RETURN QUERY SELECT false, NULL::uuid, 'forbidden'::text; RETURN;
END IF;
 IF _shop_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.shops WHERE id = _shop_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'shop_not_found'::text; RETURN;
  END IF;
  IF _client_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clients WHERE id = _client_id AND shop_id = _shop_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'client_not_found'::text; RETURN;
  END IF;
  IF _professional_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.professionals WHERE id = _professional_id AND shop_id = _shop_id AND active = true) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'professional_required'::text; RETURN;
  END IF;
  IF _service_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.services WHERE id = _service_id AND shop_id = _shop_id AND active = true) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'service_required'::text; RETURN;
  END IF;
  IF _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_time'::text; RETURN;
  END IF;
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_date'::text; RETURN;
  END IF;

  PERFORM private.trava_profissional(_professional_id);

  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text; RETURN;
  END IF;

  -- horário segurado por uma reserva viva (o pagamento online em andamento,
  -- de qualquer cliente, inclusive o mesmo): a equipe não marca por cima; a
  -- tela busca até quando a reserva vale (F26, etapa 3a, decisão E1)
  SELECT max(h.expires_at) INTO _hold_ate
    FROM public.appointment_holds AS h
   WHERE h.professional_id = _professional_id
     -- relógio de AGORA, não o do início da transação: depois de esperar a
     -- trava, a reserva pode ter vencido no meio (auditoria Codex, rodada 2)
     AND h.expires_at > clock_timestamp()
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)');
  IF _hold_ate IS NOT NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'horario_reservado_pagamento'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id AND (professional_id IS NULL OR professional_id = _professional_id)
      AND (reason IS NULL OR left(reason, 5) <> 'gcal:')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'blocked'::text; RETURN;
  END IF;

  -- fora do expediente da loja (a MESMA regra do motor de disponibilidade): a
  -- equipe pode marcar (encaixe fora de hora), mas só confirmando depois do
  -- aviso (F26, etapa 4, decisão E2). Vem depois das recusas firmes e antes do
  -- aviso do Google
  IF NOT coalesce(_confirmar_expediente, false)
     AND NOT private.brizu_no_expediente(_shop_id, _starts_at, _ends_at) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'fora_do_expediente'::text; RETURN;
  END IF;

  -- agenda do Google do profissional (calendar_busy_blocks): a equipe pode
  -- marcar por cima, mas só confirmando depois do aviso (F26, etapa 3b,
  -- decisão E1). Vem depois das recusas firmes (ocupado, reserva viva,
  -- bloqueio): o aviso só aparece quando é a única coisa no caminho
  IF NOT coalesce(_confirmar_google, false) AND (EXISTS (
      SELECT 1 FROM public.calendar_busy_blocks AS g
       WHERE g.professional_id = _professional_id
         AND g.start_time < _ends_at AND g.end_time > _starts_at
    ) OR EXISTS (
      SELECT 1 FROM public.barber_schedule_blocks AS gb
       WHERE gb.professional_id = _professional_id
         AND left(gb.reason, 5) = 'gcal:'
         AND tstzrange(gb.starts_at, gb.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
    )) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'conflito_google'::text; RETURN;
  END IF;

  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, notes)
  VALUES (_shop_id, _professional_id, _service_id, _client_id, _starts_at, _ends_at, 'confirmed', COALESCE(_price, 0), _notes)
  RETURNING id INTO _id;

  RETURN QUERY SELECT true, _id, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
  -- o Postgres derrubou esta transação num impasse de travas (40P01): tentar
  -- de novo resolve (antes caía em internal_error)
  WHEN deadlock_detected THEN
    RETURN QUERY SELECT false, NULL::uuid, 'try_again'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, NULL::uuid, 'internal_error'::text;
END; $function$;

CREATE OR REPLACE FUNCTION public.reschedule_appointment_safe(_appointment_id uuid, _professional_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone)
 RETURNS TABLE(ok boolean, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _shop uuid;
  _cur_prof uuid;
  _cur_ini timestamptz;
  _hold_ate timestamptz;
  _shop_agora uuid;
  _status_agora text;
  _prof_agora uuid;
  _ini_agora timestamptz;
  -- fica a conferência fechada na dúvida da 2450 (endurecimento de segurança,
  -- que não faz parte do que este rollback desfaz)
  _is_service_role boolean := coalesce(auth.role(), '') = 'service_role';
BEGIN
  SELECT shop_id, professional_id, starts_at INTO _shop, _cur_prof, _cur_ini
    FROM public.appointments WHERE id = _appointment_id;
  IF _shop IS NULL THEN
    RETURN QUERY SELECT false, 'appointment_not_found'::text; RETURN;
  END IF;

  IF NOT _is_service_role AND NOT public.is_shop_member(_shop) THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;

  IF _starts_at IS NULL OR _ends_at IS NULL THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;
  IF _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, 'invalid_time'::text; RETURN;
  END IF;
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.professionals
    WHERE id = _professional_id AND shop_id = _shop AND COALESCE(active, true) = true
  ) THEN
    RETURN QUERY SELECT false, 'professional_invalid'::text; RETURN;
  END IF;

  PERFORM private.trava_profissional(_professional_id);

  -- a linha relida e presa DEPOIS da trava do profissional (a mesma ordem de
  -- todas as funções da agenda): entre a leitura sem trava acima e aqui, outra
  -- operação pode ter cancelado ou encerrado o atendimento; a remarcação não o
  -- traz de volta (auditoria Codex da 20261124002310)
  SELECT a.shop_id, a.status::text, a.professional_id, a.starts_at
    INTO _shop_agora, _status_agora, _prof_agora, _ini_agora
    FROM public.appointments AS a
   WHERE a.id = _appointment_id
     FOR UPDATE;
  IF NOT FOUND OR _shop_agora IS DISTINCT FROM _shop THEN
    RETURN QUERY SELECT false, 'appointment_not_found'::text; RETURN;
  END IF;
  -- autorização de novo com a linha presa (como no mover): quem saiu da
  -- equipe durante a espera da trava não grava (auditoria Codex, rodada 4)
  IF NOT _is_service_role AND NOT public.is_shop_member(_shop) THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  IF _status_agora NOT IN ('pending', 'confirmed') THEN
    RETURN QUERY SELECT false, 'already_closed'::text; RETURN;
  END IF;
  -- outra operação moveu o atendimento (profissional ou horário) entre a
  -- leitura e a trava: aplicar esta remarcação desfaria aquela sem ninguém
  -- ver. Quem pediu confere de novo e tenta outra vez (auditoria Codex,
  -- rodada 3); sem segunda trava de profissional
  IF _prof_agora IS DISTINCT FROM _cur_prof OR _ini_agora IS DISTINCT FROM _cur_ini THEN
    RETURN QUERY SELECT false, 'try_again'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
     WHERE (professional_id = _professional_id
            OR (professional_id IS NULL AND shop_id = _shop)) -- bloqueio da loja inteira (feriado)
       AND (reason IS NULL OR left(reason, 5) <> 'gcal:')
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'blocked'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointments
     WHERE professional_id = _professional_id
       AND id <> _appointment_id
       AND status NOT IN ('canceled','no_show')
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;

  -- horário segurado por uma reserva viva (pagamento online em andamento, de
  -- qualquer cliente): a equipe e a Sofia não remarcam por cima (F26, etapa
  -- 3a, decisão E1); quem chama busca até quando a reserva vale
  SELECT max(h.expires_at) INTO _hold_ate
    FROM public.appointment_holds AS h
   WHERE h.professional_id = _professional_id
     -- relógio de AGORA, não o do início da transação: depois de esperar a
     -- trava, a reserva pode ter vencido no meio (auditoria Codex, rodada 2)
     AND h.expires_at > clock_timestamp()
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)');
  IF _hold_ate IS NOT NULL THEN
    RETURN QUERY SELECT false, 'horario_reservado_pagamento'::text; RETURN;
  END IF;

  -- fora do expediente da loja: a Sofia nunca remarca para lá (só a equipe,
  -- confirmando na tela; F26, etapa 4, decisão E2)
  IF NOT private.brizu_no_expediente(_shop, _starts_at, _ends_at) THEN
    RETURN QUERY SELECT false, 'fora_do_expediente'::text; RETURN;
  END IF;

  -- agenda do Google do profissional: a Sofia nunca marca por cima (só a
  -- equipe, confirmando na tela; F26, etapa 3b, decisão E1)
  IF (EXISTS (
      SELECT 1 FROM public.calendar_busy_blocks AS g
       WHERE g.professional_id = _professional_id
         AND g.start_time < _ends_at AND g.end_time > _starts_at
    ) OR EXISTS (
      SELECT 1 FROM public.barber_schedule_blocks AS gb
       WHERE gb.professional_id = _professional_id
         AND left(gb.reason, 5) = 'gcal:'
         AND tstzrange(gb.starts_at, gb.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
    )) THEN
    RETURN QUERY SELECT false, 'conflito_google'::text; RETURN;
  END IF;

  UPDATE public.appointments
     SET professional_id = _professional_id,
         starts_at = _starts_at,
         ends_at   = _ends_at,
         updated_at = now()
   WHERE id = _appointment_id;

  RETURN QUERY SELECT true, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, 'slot_taken'::text;
  -- impasse de travas (40P01): tentar de novo resolve (antes era internal_error)
  WHEN deadlock_detected THEN
    RETURN QUERY SELECT false, 'try_again'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, 'internal_error'::text;
END;
$function$;

COMMIT;
