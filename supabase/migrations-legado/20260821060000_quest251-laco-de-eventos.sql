-- quest251 — o outbox se realimentava sem limite
--
-- Medido no ensaio, com o consumidor rodando pela primeira vez:
--
--   fila antes ............ 570 PENDING
--   1a passada ............ 570 processados -> 660 pendentes
--   2a passada ............ 660 processados -> 816 pendentes
--   3a passada ............ 792 processados -> 972 pendentes
--   APPOINTMENT_UPDATED criados em 5 minutos .... 1.404
--
-- A fila crescia mais rápido do que era drenada. Não era carga: era ciclo.
--
-- `emit_appointment_event` dispara em QUALQUER `UPDATE` de `appointments`. E o
-- handler do canal `google_sync`, ao terminar, grava `sync_status` e
-- `last_synced_at` de volta na própria tabela — o que dispara o gatilho, cria
-- um `APPOINTMENT_UPDATED`, que vira 3 linhas de outbox, que são processadas,
-- que gravam de volta, e assim por diante.
--
-- Em produção isso cresce `outbox_events` para sempre e martela a API do Google
-- Calendar com sincronizações de um agendamento que ninguém mudou.
--
-- A correção é dizer o que é evento de negócio: mudou horário, profissional,
-- serviço, cliente, preço ou observação. Escrita de contabilidade de
-- sincronização não é. `IS NOT DISTINCT FROM` em vez de `<>` porque `NULL <>
-- NULL` é NULL, e a comparação inteira viraria falso — deixando passar
-- exatamente as colunas que costumam ser nulas.
--
-- `APPOINTMENT_STATUS_CHANGED` continua intacto: ele é avaliado ANTES desta
-- guarda, e mudança de status é evento de negócio mesmo quando nada mais muda.

CREATE OR REPLACE FUNCTION public.emit_appointment_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  ev_type domain_event_type;
  src text;
  correlation uuid;
  ev_id uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    ev_type := 'APPOINTMENT_CREATED';
    src := COALESCE(NEW.source, 'web');
  ELSIF TG_OP = 'UPDATE' AND OLD.status <> NEW.status THEN
    ev_type := 'APPOINTMENT_STATUS_CHANGED';
    src := COALESCE(NEW.source, 'web');
  ELSIF TG_OP = 'UPDATE' THEN
    -- ESCRITA DE BOOKKEEPING NAO E EVENTO DE NEGOCIO.
    --
    -- O handler de google_sync grava `sync_status` e `last_synced_at` de volta
    -- em `appointments` ao terminar. Sem esta guarda o gatilho dispara de novo,
    -- cria APPOINTMENT_UPDATED, que vira 3 linhas de outbox, que sao
    -- processadas, que gravam de volta... Medido no ensaio: a fila foi de 570
    -- para 972 em tres passadas do consumidor, com 1.404 APPOINTMENT_UPDATED
    -- criados em 5 minutos. Laco sem limite.
    --
    -- IS NOT DISTINCT FROM, nao <>: `NULL <> NULL` e NULL, e a condicao inteira
    -- viraria falso — deixando passar justamente as colunas que costumam ser
    -- nulas.
    IF (NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at)
       AND (NEW.ends_at IS NOT DISTINCT FROM OLD.ends_at)
       AND (NEW.professional_id IS NOT DISTINCT FROM OLD.professional_id)
       AND (NEW.service_id IS NOT DISTINCT FROM OLD.service_id)
       AND (NEW.client_id IS NOT DISTINCT FROM OLD.client_id)
       AND (NEW.price IS NOT DISTINCT FROM OLD.price)
       AND (NEW.notes IS NOT DISTINCT FROM OLD.notes)
    THEN
      RETURN NEW;  -- so mudou contabilidade de sincronizacao
    END IF;
    ev_type := 'APPOINTMENT_UPDATED';
    src := COALESCE(NEW.source, 'web');
  ELSE
    RETURN NEW;
  END IF;

  correlation := gen_random_uuid();

  INSERT INTO public.domain_events (
    tenant_id, aggregate_type, aggregate_id, event_type, version, source, correlation_id, payload
  ) VALUES (
    NEW.shop_id,
    'appointment',
    NEW.id,
    ev_type,
    NEW.version,
    src,
    correlation,
    jsonb_build_object(
      'appointment_id', NEW.id,
      'shop_id', NEW.shop_id,
      'professional_id', NEW.professional_id,
      'service_id', NEW.service_id,
      'starts_at', NEW.starts_at,
      'ends_at', NEW.ends_at,
      'status', NEW.status,
      'client_id', NEW.client_id,
      'google_event_id', NEW.google_event_id,
      'version', NEW.version
    )
  ) RETURNING id INTO ev_id;

  INSERT INTO public.outbox_events (
    tenant_id, event_id, event_type, aggregate_id, channel, status, payload
  ) VALUES (
    NEW.shop_id,
    ev_id,
    ev_type,
    NEW.id,
    'realtime',
    'PENDING',
    jsonb_build_object(
      'appointment_id', NEW.id,
      'shop_id', NEW.shop_id,
      'event_type', ev_type::text
    )
  );

  -- Also create outbox entries for Google and push channels
  INSERT INTO public.outbox_events (
    tenant_id, event_id, event_type, aggregate_id, channel, status, payload
  ) VALUES (
    NEW.shop_id,
    ev_id,
    ev_type,
    NEW.id,
    'google_sync',
    'PENDING',
    jsonb_build_object('appointment_id', NEW.id, 'event_type', ev_type::text)
  );

  INSERT INTO public.outbox_events (
    tenant_id, event_id, event_type, aggregate_id, channel, status, payload
  ) VALUES (
    NEW.shop_id,
    ev_id,
    ev_type,
    NEW.id,
    'push',
    'PENDING',
    jsonb_build_object('appointment_id', NEW.id, 'event_type', ev_type::text)
  );

  RETURN NEW;
END;
$function$;
