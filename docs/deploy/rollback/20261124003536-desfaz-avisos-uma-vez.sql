-- Desfaz 20261124003536 (avisos uma vez). Antes do da 20261124003534, com a fila parada e o app já de
-- volta à versão anterior (a ordem está no roteiro de deploy, item 1.273).
-- O app de antes não sabe quem já foi avisado: o que voltou para a fila só por causa de uma pessoa, ou porque a
-- reserva foi solta, sairia de novo para todos. Esse push pendente é encerrado aqui (quem ainda faltava não recebe).
-- O que ninguém recebeu (nem tentado, ou falhou com certeza para todos) segue na fila, e a reserva sem pagamento
-- o app de antes reconhece sozinho.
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

SELECT pg_temp.trocar('public.brizu_soltar_reserva_sem_cobranca(uuid, uuid, uuid)',
$de$  UPDATE public.appointments SET payment_hold_until = NULL WHERE id = _appointment_id;
  -- a equipe não foi avisada enquanto o horário esperava o pagamento. Agora ele vale: o aviso volta para a fila pelo
  -- evento mais recente, que traz o horário como está. confirmacao_unica = false: a linha do "criado" já existe, e aqui
  -- quem impede a repetição é o registro por conta (brizu_avisos_enviados)
  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, confirmacao_unica, payload)
  SELECT e.tenant_id, e.id, e.event_type, e.aggregate_id, 'push', 'PENDING', false,
         jsonb_build_object('appointment_id', e.aggregate_id, 'event_type', e.event_type::text)
    FROM public.domain_events e
   WHERE e.aggregate_type = 'appointment' AND e.aggregate_id = _appointment_id
     AND e.event_type IN ('APPOINTMENT_CREATED', 'APPOINTMENT_UPDATED', 'APPOINTMENT_STATUS_CHANGED')
     AND EXISTS (SELECT 1 FROM private.brizu_anuncios_a_equipe x WHERE x.appointment_id = _appointment_id AND NOT x.anunciado)
   ORDER BY e.version DESC
   LIMIT 1;
$de$,
$para$  UPDATE public.appointments SET payment_hold_until = NULL WHERE id = _appointment_id;
$para$);

SELECT pg_temp.trocar('private.brizu_descartar_vencidos(integer)',
$de$
      ('private.brizu_avisos_enviados', 'criado_em < pg_catalog.now() - interval ''90 days'''),$de$,
$para$$para$);

LOCK TABLE private.brizu_avisos_enviados, private.brizu_anuncios_a_equipe IN ACCESS EXCLUSIVE MODE;
-- um aviso que está saindo agora voltaria para a fila, se falhasse, já sem o registro de quem recebeu
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.outbox_events AS o
              WHERE o.channel = 'push' AND o.status = 'PROCESSING' AND o.claimed_at > now() - interval '2 minutes') THEN
    RAISE EXCEPTION 'há aviso saindo agora: espere dois minutos e rode este arquivo de novo (nada mudou)';
  END IF;
END $$;
UPDATE public.outbox_events AS o
   SET status = 'DELIVERED', processed_at = now(), next_attempt_at = NULL, last_error = 'encerrado ao desfazer a 20261124003536'
 WHERE o.channel = 'push' AND o.status = 'PENDING'
   AND EXISTS (SELECT 1 FROM private.brizu_avisos_enviados AS v WHERE v.evento_id = o.event_id AND v.situacao <> 'falhou');

DROP FUNCTION public.brizu_anunciar_horario(uuid);
DROP FUNCTION public.brizu_reservar_avisos(uuid, uuid[]);
DROP FUNCTION public.brizu_anotar_avisos(uuid, jsonb);
DROP TABLE private.brizu_avisos_enviados;
DROP TABLE private.brizu_anuncios_a_equipe;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
