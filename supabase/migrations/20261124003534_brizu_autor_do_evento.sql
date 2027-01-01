-- 1.273 (1 de 2): o evento do agendamento guarda quem fez.
--
-- O aviso à equipe não vai para quem fez a mudança. Quem criava pelo painel recebia o próprio aviso: o evento não
-- dizia quem foi, e o servidor adivinhava pelo histórico, que não tem linha para a criação.
--
--  1. domain_events.autor: a conta. Sai (nulo) quando a conta é excluída. Só o servidor lê e grava a tabela
--     (20261124003332): nem o cliente nem a equipe chegam a ela pela API.
--  2. O gatilho anota a pessoa da sessão. No agendamento do painel quem grava é o servidor, e a função que recebe
--     o ator já conferido anota essa pessoa. Quem vem do suporte da plataforma é anotado como a própria pessoa.
--  3. Anotar NUNCA impede um agendamento: a falha é engolida e o autor fica nulo (a equipe inteira é avisada).
--
-- Desfazer: docs/deploy/rollback/20261124003534-desfaz-autor-do-evento.sql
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

ALTER TABLE public.domain_events ADD COLUMN autor uuid REFERENCES auth.users (id) ON DELETE SET NULL;
COMMENT ON COLUMN public.domain_events.autor IS
  'Conta de quem fez a mudança (20261124003534). NULL: servidor, cliente sem conta ou conta excluída.';
CREATE INDEX domain_events_autor_idx ON public.domain_events (autor) WHERE autor IS NOT NULL;

CREATE FUNCTION private.brizu_anotar_autor(_evento uuid, _autor uuid DEFAULT NULL) RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
BEGIN
  UPDATE public.domain_events SET autor = coalesce(_autor, auth.uid()) WHERE id = _evento AND autor IS NULL;
EXCEPTION WHEN OTHERS THEN
  -- o agendamento vale mais que a anotação
  RAISE LOG 'brizu_anotar_autor: %', SQLSTATE;
END;
$fn$;
COMMENT ON FUNCTION private.brizu_anotar_autor(uuid, uuid) IS
  'Anota no evento quem fez a mudança. Qualquer falha é engolida: anotar nunca impede um agendamento.';
REVOKE ALL ON FUNCTION private.brizu_anotar_autor(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar('public.emit_appointment_event()',
$de$  ) RETURNING id INTO ev_id;
$de$,
$para$  ) RETURNING id INTO ev_id;
  PERFORM private.brizu_anotar_autor(ev_id);
$para$);

SELECT pg_temp.trocar('public.book_appointment_admin_authorized(uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text, boolean, boolean)',
$de$  return query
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
$de$,
$para$  for ok, appointment_id, error in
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
$para$);

SELECT pg_temp.trocar('public.brizu_criar_recorrencia(uuid, text, integer, timestamptz[], timestamptz[])',
$de$  ) RETURNING id INTO _evento;
$de$,
$para$  ) RETURNING id INTO _evento;
  PERFORM private.brizu_anotar_autor(_evento, _uid);
$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
