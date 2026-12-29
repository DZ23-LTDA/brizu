-- 3564 (item 1.213, F3): um aviso por pessoa, e a ausência não custa nada ao cliente.
--
--  1. Passar para outro, cancelar e "Oferecer novo horário" deixam o horário numa fila, uma linha por ausência e destinatário,
--     enviada dois minutos depois da última ação. Três horários da mesma pessoa (inclusive de filhos) viram uma mensagem.
--  2. Os avisos comuns de mudança e de hora nova não vão ao cliente desses horários.
--  3. Enquanto o horário é de um ausente, desistir não tem taxa e remarcar pelo link não esbarra na janela nem no limite: a mesma
--     pergunta do atraso (private.brizu_movido_pelo_atraso) passa a responder sim.
-- Depois da 20261124003528, da 20261124003529 e da 20261124003563.
-- Desfazer: docs/deploy/rollback/20261124003564-desfaz-aviso-unico-da-ausencia.sql
-- Prova: tests/sql/horarios-para-resolver.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3564: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- a ausência ativa que cobre esta hora deste profissional, ou vazio
CREATE FUNCTION private.brizu_ausencia_na_hora(_professional_id uuid, _quando timestamptz) RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT u.id FROM private.brizu_ausencias AS u
   WHERE u.professional_id = _professional_id AND u.situacao = 'ativa' AND u.bloqueio_id IS NOT NULL
     AND _quando >= u.inicio AND _quando < u.fim
   ORDER BY u.registrada_em DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION private.brizu_ausencia_na_hora(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- põe o horário no aviso que ainda espera para a mesma pessoa, ou abre um. Devolve falso quando não há evento para pendurar
CREATE FUNCTION private.brizu_juntar_ao_aviso_da_ausencia(_ausencia_id uuid, _appointment_id uuid, _oferta boolean) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_evento record;
  v_proprio uuid;
  v_quem text;
  v_item jsonb := jsonb_build_object('id', _appointment_id, 'oferta', _oferta);
BEGIN
  SELECT e.id, e.tenant_id, e.event_type INTO v_evento
    FROM public.domain_events AS e
   WHERE e.aggregate_type = 'appointment' AND e.aggregate_id = _appointment_id
   ORDER BY e.version DESC, e.created_at DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- numa oferta nada mudou agora: os avisos que esperam (a confirmação da reserva, por exemplo) são de outra coisa
  IF NOT _oferta THEN
    -- o aviso genérico do aparelho continua indo para a equipe, e deixa de ir para o cliente
    UPDATE public.outbox_events AS o SET payload = o.payload || '{"cliente_a_parte": true}'
     WHERE o.event_id = v_evento.id AND o.channel = 'push' AND o.status = 'PENDING';
    -- o cancelamento também enfileira um WhatsApp só ao cliente: ele é o mesmo aviso, e não sai em dobro
    DELETE FROM public.outbox_events AS o
     WHERE o.event_id = v_evento.id AND o.channel = 'whatsapp' AND o.status = 'PENDING' AND o.payload ->> 'status' = 'canceled';
  END IF;
  SELECT coalesce(private.brizu_telefone_do_destinatario(a.id), a.client_id::text, a.id::text) INTO v_quem
    FROM public.appointments AS a WHERE a.id = _appointment_id;
  -- uma linha por ausência e pessoa: a trava impede duas ações de abrirem duas
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-aviso-ausencia:' || _ausencia_id::text, 0));
  UPDATE public.outbox_events AS o
     SET payload = jsonb_set(o.payload, '{horarios}',
           coalesce((SELECT jsonb_agg(x) FROM jsonb_array_elements(o.payload -> 'horarios') AS x
                      WHERE x ->> 'id' <> _appointment_id::text), '[]'::jsonb) || v_item),
         next_attempt_at = now() + interval '2 minutes'
   WHERE o.channel = 'ausencia' AND o.status = 'PENDING' AND o.tenant_id = v_evento.tenant_id
     AND o.payload ->> 'ausencia' = _ausencia_id::text AND o.payload ->> 'pessoa' = md5(v_quem);
  IF NOT FOUND THEN
    -- evento próprio: é por ele que o envio não se repete, e reaproveitar o do horário calaria uma segunda oferta. O agregado é
    -- a ausência: quem lê a história do atendimento (o aviso à equipe procura a versão anterior) não o pode encontrar
    INSERT INTO public.domain_events (tenant_id, aggregate_type, aggregate_id, event_type, source, payload)
    VALUES (v_evento.tenant_id, 'brizu_aviso_de_ausencia', _ausencia_id, v_evento.event_type, 'ausencia',
            jsonb_build_object('ausencia', _ausencia_id))
    RETURNING id INTO v_proprio;
    INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, next_attempt_at, payload,
                                      confirmacao_unica)
    VALUES (v_evento.tenant_id, v_proprio, v_evento.event_type, _appointment_id, 'ausencia', 'PENDING',
            now() + interval '2 minutes',
            jsonb_build_object('ausencia', _ausencia_id, 'pessoa', md5(v_quem), 'horarios', jsonb_build_array(v_item)), false);
  END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_juntar_ao_aviso_da_ausencia(uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_enfileirar_aviso_da_ausencia() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_ausencia uuid := private.brizu_ausencia_na_hora((NEW.detalhes -> 'de' ->> 'professional_id')::uuid,
                                                    (NEW.detalhes -> 'de' ->> 'starts_at')::timestamptz);
BEGIN
  IF v_ausencia IS NOT NULL THEN
    PERFORM private.brizu_juntar_ao_aviso_da_ausencia(v_ausencia, NEW.appointment_id, false);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_enfileirar_aviso_da_ausencia() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_enfileirar_aviso_da_ausencia
  AFTER INSERT ON public.appointment_status_history
  FOR EACH ROW WHEN (NEW.evento = 'horario' AND NEW.origem = 'equipe')
  EXECUTE FUNCTION private.brizu_enfileirar_aviso_da_ausencia();

-- o cancelamento não passa pelo histórico: o gatilho é na própria linha. O nome começa por "trg_z" para disparar depois do
-- evento (trg_appointment_event), que é onde o aviso se pendura
CREATE FUNCTION private.brizu_enfileirar_cancelado_da_ausencia() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_ausencia uuid := private.brizu_ausencia_na_hora(NEW.professional_id, NEW.starts_at);
BEGIN
  -- com sinal pago fica o aviso de sempre, que é o que fala da devolução
  IF v_ausencia IS NOT NULL AND private.brizu_sinal_do_atendimento(NEW.id) IS DISTINCT FROM 'pago' THEN
    PERFORM private.brizu_juntar_ao_aviso_da_ausencia(v_ausencia, NEW.id, false);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_enfileirar_cancelado_da_ausencia() FROM PUBLIC, anon, authenticated, service_role;
-- só o cancelamento pela equipe: é o que liga o aviso ao cliente em cancel_appointment
CREATE TRIGGER trg_z_brizu_cancelado_da_ausencia
  AFTER UPDATE OF status ON public.appointments
  FOR EACH ROW WHEN (NEW.status = 'canceled' AND OLD.status IS DISTINCT FROM NEW.status
                     AND current_setting('brizu.avisar_cliente', true) = 'on')
  EXECUTE FUNCTION private.brizu_enfileirar_cancelado_da_ausencia();

CREATE FUNCTION public.brizu_oferecer_novo_horario(_appointment_id uuid) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  a public.appointments%ROWTYPE;
  v_ausencia uuid;
BEGIN
  SELECT * INTO a FROM public.appointments WHERE id = _appointment_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.brizu_operador_da_agenda(a.shop_id, auth.uid()) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  v_ausencia := private.brizu_ausencia_na_hora(a.professional_id, a.starts_at);
  IF v_ausencia IS NULL OR a.status NOT IN ('pending', 'confirmed') OR a.ends_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF private.brizu_tem_como_avisar(_appointment_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_COMO_AVISAR');
  END IF;
  IF private.brizu_juntar_ao_aviso_da_ausencia(v_ausencia, _appointment_id, true) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_oferecer_novo_horario(uuid) IS
  'Põe o cliente de um horário de ausente na fila do aviso, para escolher outro. Só quem opera a agenda. Códigos: NAO_ENCONTRADO, SEM_COMO_AVISAR.';
REVOKE ALL ON FUNCTION public.brizu_oferecer_novo_horario(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_oferecer_novo_horario(uuid) TO authenticated;

-- só o servidor: o que a mensagem diz de cada horário, lido na hora do envio
CREATE FUNCTION public.brizu_aviso_ao_cliente_da_ausencia(_ausencia_id uuid, _ids uuid[]) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT jsonb_build_object(
           'ausente', p.name, 'estabelecimento', s.name, 'fuso', s.timezone,
           'horarios', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                 'id', a.id, 'cliente', coalesce(c.name, a.atendido_nome), 'servico', sv.name, 'inicio', a.starts_at, 'situacao', a.status,
                                 'profissional', ap.name, 'ainda_ausente', private.brizu_de_ausente(a.id),
                                 'mudou', a.professional_id <> u.professional_id OR a.starts_at < u.inicio OR a.starts_at >= u.fim,
                                 'telefone', private.brizu_telefone_do_destinatario(a.id)) ORDER BY a.starts_at), '[]'::jsonb)
                          FROM public.appointments AS a
                          LEFT JOIN public.clients AS c ON c.id = a.client_id
                          JOIN public.professionals AS ap ON ap.id = a.professional_id
                          LEFT JOIN public.services AS sv ON sv.id = a.service_id
                         -- sem cortar pelo relógio: o que a equipe mudou o cliente precisa saber, ainda que a hora já tenha passado
                         WHERE a.id = ANY (_ids) AND a.shop_id = u.shop_id))
    FROM private.brizu_ausencias AS u
    JOIN public.professionals AS p ON p.id = u.professional_id
    JOIN public.shops AS s ON s.id = u.shop_id
   WHERE u.id = _ausencia_id
$$;
REVOKE ALL ON FUNCTION public.brizu_aviso_ao_cliente_da_ausencia(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_aviso_ao_cliente_da_ausencia(uuid, uuid[]) TO service_role;

-- o que a equipe mudar por causa da ausência tem o aviso dela: a hora nova (3529) se cala
SELECT pg_temp.trocar('private.brizu_enfileirar_hora_nova()',
  $de$  SELECT e.id, e.tenant_id, e.event_type INTO v_evento
$de$,
  $para$  IF private.brizu_ausencia_na_hora((NEW.detalhes -> 'de' ->> 'professional_id')::uuid, v_sabia) IS NOT NULL THEN
    RETURN NULL;
  END IF;
  SELECT e.id, e.tenant_id, e.event_type INTO v_evento
$para$);

-- a isenção do atraso vale para a ausência: sem taxa, sem janela e sem limite do link
CREATE OR REPLACE FUNCTION private.brizu_movido_pelo_atraso(_appointment_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_atrasos_do_horario AS t WHERE t.appointment_id = _appointment_id)
      OR private.brizu_de_ausente(_appointment_id)
      -- passado para outro por causa da ausência: quem não puder com o novo também não paga
      OR EXISTS (SELECT 1 FROM public.appointment_status_history AS h
                  WHERE h.appointment_id = _appointment_id AND h.evento = 'horario'
                    AND private.brizu_ausencia_na_hora((h.detalhes -> 'de' ->> 'professional_id')::uuid,
                                                       (h.detalhes -> 'de' ->> 'starts_at')::timestamptz) IS NOT NULL)
$$;
COMMENT ON FUNCTION private.brizu_movido_pelo_atraso(uuid) IS
  'O profissional atrasou ou não vem: desistir e remarcar não custam ao cliente. Verdadeiro ou falso, nunca vazio.';

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
