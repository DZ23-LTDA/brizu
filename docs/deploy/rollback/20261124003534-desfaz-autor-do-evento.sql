-- Desfaz 20261124003534 (autor do evento). Primeiro o app volta, depois o desfazer da 20261124003536, depois este.
-- Quem fez cada mudança deixa de ser guardado e o que foi anotado se perde; o histórico do horário continua.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

SELECT pg_temp.trocar('public.emit_appointment_event()',
$de$  ) RETURNING id INTO ev_id;
  PERFORM private.brizu_anotar_autor(ev_id);
$de$,
$para$  ) RETURNING id INTO ev_id;
$para$);

SELECT pg_temp.trocar('public.book_appointment_admin_authorized(uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, boolean, boolean)',
$de$  for ok, appointment_id, error in
  select booked.ok, booked.appointment_id, booked.error
  from public.book_appointment_admin(
    _shop_id,
    _professional_id,
    _service_id,
    _client_id,
    _starts_at,
    _ends_at,
    _price,
    _notes,
    _confirmar_google,
    _confirmar_expediente
  ) booked
  loop
    -- quem agenda é o servidor em nome da pessoa: o evento que nasceu agora leva a pessoa
    if ok then
      perform private.brizu_anotar_autor(e.id, _actor_id)
         from public.domain_events e
        where e.aggregate_type = 'appointment' and e.aggregate_id = book_appointment_admin_authorized.appointment_id
          and e.event_type = 'APPOINTMENT_CREATED' and e.created_at = transaction_timestamp();
    end if;
    return next;
  end loop;
$de$,
$para$  return query
  select booked.ok, booked.appointment_id, booked.error
  from public.book_appointment_admin(
    _shop_id,
    _professional_id,
    _service_id,
    _client_id,
    _starts_at,
    _ends_at,
    _price,
    _notes,
    _confirmar_google,
    _confirmar_expediente
  ) booked;
$para$);

SELECT pg_temp.trocar('public.brizu_criar_recorrencia(uuid, text, integer, timestamptz[], timestamptz[])',
$de$  ) RETURNING id INTO _evento;
  PERFORM private.brizu_anotar_autor(_evento, _uid);
$de$,
$para$  ) RETURNING id INTO _evento;
$para$);

DROP FUNCTION private.brizu_anotar_autor(uuid, uuid);
DROP INDEX public.domain_events_autor_idx;
ALTER TABLE public.domain_events DROP COLUMN autor;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
