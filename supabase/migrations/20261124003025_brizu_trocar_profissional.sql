-- A1b: trocar o profissional do atendimento, com a regra no banco e o histórico dizendo de quem para quem.
--
-- 1) brizu_mover_atendimento (def. vigente: 20261124002370) já troca o profissional (operador da loja; destino da
--    loja e ativo; trava do profissional de destino antes da linha; choque, reserva de pagamento, bloqueio, expediente
--    e Google). Faltava conferir que o destino ATENDE o serviço do atendimento: agora, quando o profissional MUDA, é preciso o vínculo em professional_services (shop, profissional, serviço), a MESMA regra
--    das reservas (book_appointment_guest/whatsapp: sem vínculo = professional_service_mismatch; não há "loja sem
--    vínculo atende tudo" nas reservas, então aqui também não). Código novo: PROFISSIONAL_NAO_ATENDE. Vale também para o
--    arrastar na Agenda. O resto do corpo é igual ao da 2370.
-- 2) brizu_historico_do_atendimento (20261124003005) passa a devolver os NOMES do profissional de antes e de depois
--    (de_profissional, para_profissional; só quando mudou e ambos são desta loja) e mudou_horario, para a tela dizer
--    "Profissional trocado de Rui para Ana por <quem>". Mudar as colunas de retorno exige DROP + CREATE (mesmos grants).
-- Rollback: docs/deploy/rollback/20261124003025-desfaz-trocar-profissional.sql.
BEGIN;

DROP FUNCTION IF EXISTS public.brizu_historico_do_atendimento(uuid);

CREATE OR REPLACE FUNCTION public.brizu_mover_atendimento(_appointment_id uuid, _professional_id uuid, _starts_at timestamp with time zone, _confirmar_google boolean DEFAULT false, _confirmar_expediente boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _apt record;
  _ends timestamptz;
  _hold_ate timestamptz;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _appointment_id IS NULL OR _professional_id IS NULL OR _starts_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;

  -- autoriza sem trava (quem não tem acesso não trava a linha de ninguém)
  SELECT a.shop_id INTO _shop FROM public.appointments a WHERE a.id = _appointment_id;
  IF _shop IS NULL OR NOT public.brizu_operador_da_agenda(_shop, _uid) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;

  -- o profissional de destino é desta loja e está ativo ANTES de pegar a trava
  -- dele (quem opera a agenda não trava a chave de um profissional qualquer)
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals p
     WHERE p.id = _professional_id AND p.shop_id = _shop AND p.active = true
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_INVALIDO');
  END IF;

  -- ORDEM DAS TRAVAS (F26, etapa 3a): a trava do profissional de destino ANTES
  -- da linha do atendimento, como na remarcação da Sofia
  -- (reschedule_appointment_safe) e nas reservas. Com a linha primeiro, o
  -- arrastar e a Sofia mexendo no mesmo atendimento se esperavam em cruz e o
  -- Postgres derrubava um deles (40P01). Uma trava de profissional só, sempre
  -- antes de qualquer linha.
  PERFORM private.trava_profissional(_professional_id);

  SELECT a.id, a.shop_id, a.status, a.starts_at, a.ends_at, a.professional_id, a.service_id
    INTO _apt
    FROM public.appointments a WHERE a.id = _appointment_id FOR UPDATE;
  -- autorização inteira de novo com a linha travada
  IF NOT FOUND OR _apt.shop_id IS DISTINCT FROM _shop
     OR NOT public.brizu_operador_da_agenda(_shop, _uid) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  IF _apt.status NOT IN ('pending', 'confirmed') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ESTADO_INVALIDO', 'status', _apt.status::text);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals p
     WHERE p.id = _professional_id AND p.shop_id = _shop AND p.active = true
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_INVALIDO');
  END IF;

  -- a duração é a do atendimento (não vem da tela)
  _ends := _starts_at + (_apt.ends_at - _apt.starts_at);
  IF _starts_at = _apt.starts_at AND _professional_id = _apt.professional_id THEN
    RETURN jsonb_build_object('ok', true, 'idempotente', true,
      'starts_at', _apt.starts_at, 'ends_at', _apt.ends_at, 'professional_id', _apt.professional_id);
  END IF;
  -- A1b: trocar o PROFISSIONAL só para quem atende o serviço do atendimento: a mesma regra das reservas
  -- (book_appointment_guest/whatsapp: professional_services liga o profissional ao serviço; sem vínculo é
  -- professional_service_mismatch). Vale para o arrastar também (appointments.service_id é NOT NULL).
  IF _professional_id IS DISTINCT FROM _apt.professional_id
     AND NOT EXISTS (
       SELECT 1 FROM public.professional_services ps
        WHERE ps.shop_id = _shop AND ps.professional_id = _professional_id
          AND ps.service_id = _apt.service_id
     ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_NAO_ATENDE');
  END IF;
  -- como book_appointment_admin: não agenda no passado
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DATA_INVALIDA');
  END IF;

  -- choque de horário: já sob a MESMA trava consultiva do profissional que
  -- book_appointment_admin usa (pega no início; reservas e movimentos se
  -- enfileiram)
  IF EXISTS (
    SELECT 1 FROM public.appointments o
     WHERE o.professional_id = _professional_id
       AND o.id <> _appointment_id
       AND o.status NOT IN ('canceled', 'no_show')
       AND tstzrange(o.starts_at, o.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_OCUPADO');
  END IF;
  -- horário segurado por uma reserva viva (pagamento online em andamento, de
  -- qualquer cliente): a equipe não move por cima; devolve até quando ela vale
  SELECT max(h.expires_at) INTO _hold_ate
    FROM public.appointment_holds AS h
   WHERE h.professional_id = _professional_id
     -- relógio de AGORA, não o do início da transação: depois de esperar a
     -- trava, a reserva pode ter vencido no meio (auditoria Codex, rodada 2)
     AND h.expires_at > clock_timestamp()
     AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)');
  IF _hold_ate IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_RESERVADO_PAGAMENTO', 'ate', _hold_ate);
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks b
     WHERE b.shop_id = _shop AND (b.professional_id IS NULL OR b.professional_id = _professional_id)
       AND (b.reason IS NULL OR left(b.reason, 5) <> 'gcal:')
       AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'BLOQUEADO');
  END IF;
  -- fora do expediente da loja: move só com a confirmação da equipe depois do
  -- aviso (F26, etapa 4, decisão E2)
  IF NOT coalesce(_confirmar_expediente, false)
     AND NOT private.brizu_no_expediente(_shop, _starts_at, _ends) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORA_DO_EXPEDIENTE');
  END IF;
  -- agenda do Google do profissional de destino: move por cima só com a
  -- confirmação da equipe depois do aviso (F26, etapa 3b, decisão E1)
  IF NOT coalesce(_confirmar_google, false) AND (EXISTS (
      SELECT 1 FROM public.calendar_busy_blocks AS g
       WHERE g.professional_id = _professional_id
         AND g.start_time < _ends AND g.end_time > _starts_at
    ) OR EXISTS (
      SELECT 1 FROM public.barber_schedule_blocks AS gb
       WHERE gb.professional_id = _professional_id
         AND left(gb.reason, 5) = 'gcal:'
         AND tstzrange(gb.starts_at, gb.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
    )) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONFLITO_GOOGLE');
  END IF;

  BEGIN
    UPDATE public.appointments
       SET starts_at = _starts_at, ends_at = _ends, professional_id = _professional_id
     WHERE id = _appointment_id;
  EXCEPTION
    -- última barreira: a restrição appointments_no_overlap
    WHEN exclusion_violation THEN
      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_OCUPADO');
  END;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_appointment_id, _shop, 'horario', _apt.status, _apt.status, _uid, 'equipe', NULL,
     jsonb_build_object(
       'de', jsonb_build_object('starts_at', _apt.starts_at, 'ends_at', _apt.ends_at,
                                'professional_id', _apt.professional_id),
       'para', jsonb_build_object('starts_at', _starts_at, 'ends_at', _ends,
                                  'professional_id', _professional_id)));

  RETURN jsonb_build_object('ok', true, 'idempotente', false,
    'starts_at', _starts_at, 'ends_at', _ends, 'professional_id', _professional_id);
END;
$function$;

CREATE FUNCTION public.brizu_historico_do_atendimento(_appointment_id uuid)
RETURNS TABLE (
  criado_em timestamptz,
  evento text,
  de text,
  para text,
  quem text,
  quem_e_cliente boolean,
  origem text,
  motivo text,
  de_profissional text,
  para_profissional text,
  mudou_horario boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT ultimas.criado_em, ultimas.evento, ultimas.de, ultimas.para, ultimas.quem, ultimas.quem_e_cliente,
         ultimas.origem, ultimas.motivo, ultimas.de_profissional, ultimas.para_profissional, ultimas.mudou_horario
    FROM (
      SELECT h.criado_em, h.evento, h.de::text AS de, h.para::text AS para,
             CASE WHEN h.feito_por IS NULL THEN NULL
                  ELSE coalesce(nullif(btrim(p.full_name), ''), 'Equipe') END AS quem,
             -- quem fez é o CLIENTE deste atendimento: a conta dona da ficha, ou a que agendou logada. Não deduz
             -- por exclusão da equipe (quem saiu da equipe depois deixaria de ser membro e viraria "cliente")
             coalesce(
               h.feito_por IS NOT NULL
               AND (coalesce(a.agendado_por = h.feito_por, false)
                    OR EXISTS (SELECT 1 FROM public.clients c
                                WHERE c.id = a.client_id
                                  AND (c.user_id = h.feito_por OR c.auth_user_id = h.feito_por))),
               false) AS quem_e_cliente,
             h.origem, h.motivo,
             -- A1b: o evento de horário guarda de/para (horário e profissional); quando o PROFISSIONAL mudou, os
             -- dois nomes (da MESMA loja; nunca o uuid). Só quando os dois existem e são diferentes
             CASE WHEN h.evento = 'horario'
                       AND (h.detalhes -> 'de' ->> 'professional_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       AND (h.detalhes -> 'para' ->> 'professional_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       AND (h.detalhes -> 'de' ->> 'professional_id') <> (h.detalhes -> 'para' ->> 'professional_id')
                  THEN (SELECT pr.name FROM public.professionals pr
                         WHERE pr.id = (h.detalhes -> 'de' ->> 'professional_id')::uuid AND pr.shop_id = a.shop_id)
             END AS de_profissional,
             CASE WHEN h.evento = 'horario'
                       AND (h.detalhes -> 'de' ->> 'professional_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       AND (h.detalhes -> 'para' ->> 'professional_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       AND (h.detalhes -> 'de' ->> 'professional_id') <> (h.detalhes -> 'para' ->> 'professional_id')
                  THEN (SELECT pr.name FROM public.professionals pr
                         WHERE pr.id = (h.detalhes -> 'para' ->> 'professional_id')::uuid AND pr.shop_id = a.shop_id)
             END AS para_profissional,
             coalesce(h.evento = 'horario'
                      AND (h.detalhes -> 'de' ->> 'starts_at') IS DISTINCT FROM (h.detalhes -> 'para' ->> 'starts_at'),
                      false) AS mudou_horario,
             h.id
        FROM public.appointments a
        JOIN public.appointment_status_history h ON h.appointment_id = a.id
        LEFT JOIN public.profiles p ON p.id = h.feito_por
       WHERE a.id = _appointment_id
         AND auth.uid() IS NOT NULL
         AND (public.brizu_operador_da_agenda(a.shop_id, auth.uid())
              OR public.brizu_profissional_do_atendimento(a.id, auth.uid()))
       ORDER BY h.criado_em DESC, h.id DESC
       LIMIT 50
    ) AS ultimas
   ORDER BY ultimas.criado_em ASC, ultimas.id ASC;
$$;

COMMENT ON FUNCTION public.brizu_historico_do_atendimento(uuid) IS
  'Histórico do atendimento (até 50 linhas, em ordem cronológica) com o nome de quem fez; nos eventos de horário, os nomes do profissional de antes e de depois quando ele mudou. Só o operador da loja ou o profissional DO atendimento veem; os demais, e o atendimento inexistente, recebem zero linhas. Nunca devolve o uuid do ator.';

REVOKE ALL ON FUNCTION public.brizu_historico_do_atendimento(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_historico_do_atendimento(uuid) TO authenticated;

COMMENT ON FUNCTION public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean, boolean) IS
  'Mover atendimento (arrastar na Agenda e Trocar profissional): operadores da loja; só em aberto; mesma duração; ao trocar o profissional, o destino precisa atender o serviço (professional_services); choque de horário, reserva de pagamento viva e bloqueio conferidos no banco com a trava do profissional; fora do expediente só com _confirmar_expediente e conflito com a agenda do Google só com _confirmar_google (avisos na tela); histórico.';

COMMIT;
