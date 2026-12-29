-- 3529 (item 1.268): quando a equipe muda a hora, o cliente recebe a hora nova, mesmo sem conta.
--
-- Hoje só quem tem conta é avisado, e o aviso do aparelho diz "Agendamento remarcado", sem a hora.
--
--  1. O aviso nasce do histórico: toda mudança de hora feita pela equipe já grava lá a hora de antes e a nova, venha do arrastar,
--     do Remarcar ou da Sofia. O atraso do profissional tem o aviso dele (20261124003527) e fica de fora.
--  2. Uma linha na fila, no canal 'hora_nova', um minuto depois. Mudou de novo nesse minuto: fica só a última, partindo da hora que o
--     cliente conhecia. Voltou à hora de antes: não há o que avisar. Se um aviso anterior está saindo agora, não se sabe qual hora
--     ele conhece, e a mensagem diz só a nova.
--  3. O aviso genérico do aparelho continua indo para a equipe, e deixa de ir para o cliente deste horário.
--  4. Trocar só o profissional, sem mudar a hora, continua como era.
-- Depois da 20261124003527, de onde vem private.brizu_tem_como_avisar, e da 20261124003536 (cada conta recebe cada aviso uma vez).
-- Desfazer: docs/deploy/rollback/20261124003529-desfaz-hora-nova-ao-remarcar.sql
-- Prova: tests/sql/hora-nova-ao-remarcar.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION private.brizu_enfileirar_hora_nova() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_sabia timestamptz := (NEW.detalhes -> 'de' ->> 'starts_at')::timestamptz;
  v_nova timestamptz := (NEW.detalhes -> 'para' ->> 'starts_at')::timestamptz;
  v_calados integer;
  v_evento record;
BEGIN
  IF coalesce(current_setting('brizu.atraso', true), '') = 'on' OR v_nova IS NULL OR v_nova IS NOT DISTINCT FROM v_sabia THEN
    RETURN NULL;
  END IF;
  SELECT e.id, e.tenant_id, e.event_type INTO v_evento
    FROM public.domain_events AS e
   WHERE e.aggregate_type = 'appointment' AND e.aggregate_id = NEW.appointment_id
   ORDER BY e.version DESC, e.created_at DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- quem é o cliente e quem é a equipe, só o envio sabe: aqui fica a marca
  UPDATE public.outbox_events AS o SET payload = o.payload || '{"cliente_a_parte": true}'
   WHERE o.event_id = v_evento.id AND o.channel = 'push' AND o.status = 'PENDING';

  -- o que ainda não saiu: a pessoa só conhece a hora de antes dele
  WITH calados AS (
    DELETE FROM public.outbox_events AS o
     WHERE o.channel = 'hora_nova' AND o.aggregate_id = NEW.appointment_id AND o.status = 'PENDING'
    RETURNING (o.payload ->> 'de')::timestamptz AS de)
  SELECT count(*), CASE WHEN count(*) = 0 THEN v_sabia ELSE min(c.de) END INTO v_calados, v_sabia FROM calados AS c;
  -- um aviso saindo agora pode chegar ou se calar; o do atraso que ainda espera vai se calar, e a hora do histórico é a dele. Sem
  -- saber qual hora o cliente conhece, a mensagem não a cita
  IF EXISTS (
    SELECT 1 FROM public.outbox_events AS o
     WHERE (o.channel = 'hora_nova' AND o.status = 'PROCESSING' AND o.aggregate_id = NEW.appointment_id)
        OR (o.channel = 'atraso' AND o.tenant_id = v_evento.tenant_id
            AND (o.status = 'PROCESSING' OR (o.status = 'PENDING' AND v_calados = 0))
            AND o.payload -> 'horarios' @> jsonb_build_array(jsonb_build_object('id', NEW.appointment_id)))) THEN
    v_sabia := NULL;
  END IF;

  IF v_nova IS DISTINCT FROM v_sabia AND private.brizu_tem_como_avisar(NEW.appointment_id) THEN
    INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, next_attempt_at, payload)
    VALUES (v_evento.tenant_id, v_evento.id, v_evento.event_type, NEW.appointment_id, 'hora_nova', 'PENDING',
            now() + interval '1 minute', jsonb_build_object('de', v_sabia, 'para', v_nova));
  END IF;
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.brizu_enfileirar_hora_nova() IS
  'A equipe mudou a hora: enfileira um aviso ao cliente com a hora nova (20261124003529). Só o que ainda não saiu é trocado.';
REVOKE ALL ON FUNCTION private.brizu_enfileirar_hora_nova() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_enfileirar_hora_nova
  AFTER INSERT ON public.appointment_status_history
  FOR EACH ROW WHEN (NEW.evento = 'horario' AND NEW.origem = 'equipe')
  EXECUTE FUNCTION private.brizu_enfileirar_hora_nova();

CREATE FUNCTION public.brizu_aviso_da_hora_nova(_appointment_id uuid, _para timestamptz) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT jsonb_build_object(
           'telefone', private.brizu_telefone_do_destinatario(a.id), 'cliente', c.name,
           'profissional', p.name, 'estabelecimento', s.name, 'fuso', s.timezone)
    FROM public.appointments AS a
    JOIN public.shops AS s ON s.id = a.shop_id
    JOIN public.professionals AS p ON p.id = a.professional_id
    JOIN public.clients AS c ON c.id = a.client_id
   WHERE a.id = _appointment_id AND a.starts_at = _para AND a.starts_at > now() AND a.status IN ('pending', 'confirmed')
$$;
COMMENT ON FUNCTION public.brizu_aviso_da_hora_nova(uuid, timestamptz) IS
  'Só o servidor. O que dizer ao cliente sobre a hora nova; vazio se a hora já mudou de novo, o horário caiu ou começou.';
REVOKE ALL ON FUNCTION public.brizu_aviso_da_hora_nova(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_aviso_da_hora_nova(uuid, timestamptz) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
