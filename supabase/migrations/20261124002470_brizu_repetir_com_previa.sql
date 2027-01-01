-- Tela "Repetir" da Agenda (R021, G0-R021, aprovado pelo orquestrador em
-- 2026-12-11; número 2470 reservado por ele).
--
-- Antes: brizu_criar_recorrencia (20261124001940) criava as repetições pelo
-- caminho de book_appointment_admin e PULAVA, sem como confirmar, toda data
-- fora do expediente ou com compromisso no Google (passava os confirmar_* como
-- false); feriado saía como "blocked" genérico; o mensal era +30 dias; nenhuma
-- tela a usava.
--
-- Agora:
--   1. private.brizu_recorrencia_pai confere o atendimento de origem (sessão,
--      papel na agenda, loja liberada, plano, estado, dados, série única,
--      pacote, preço) com a linha TRAVADA: a prévia e a criação usam a mesma;
--   2. private.brizu_recorrencia_datas calcula as datas no FUSO DA LOJA: semanal
--      e quinzenal somam 7 e 14 dias; o mensal é o MESMO DIA DO MÊS, e quando o
--      dia não existe (31 em abril, 29 de fevereiro) usa o último dia do mês,
--      marcado (ultimo_dia_do_mes) para a tela destacar;
--   3. brizu_prever_recorrencia mostra, ANTES de criar, cada data com o que
--      conflita. A decisão é do banco: roda a MESMA book_appointment_admin num
--      subbloco que sempre desfaz (nada fica: nem atendimento, nem evento, nem
--      outbox). Fora do expediente e conflito com o Google são avisos que a
--      pessoa pode confirmar por data; feriado, bloqueio, ocupado, reserva de
--      pagamento e data passada não se criam;
--   4. brizu_criar_recorrencia ganha as listas de datas confirmadas
--      (_confirmar_expediente_em, _confirmar_google_em) e REVALIDA tudo no banco
--      (a prévia pode ter ficado velha entre a tela e o clique): o que não passa
--      volta em skipped com o motivo; feriado tem motivo próprio. Limite de 1 a
--      52 datas, recusado também aqui.
-- Quem prevê é quem pode criar: as mesmas permissões, conferidas no banco.
BEGIN;

ALTER TYPE public.domain_event_type ADD VALUE IF NOT EXISTS 'APPOINTMENT_SERIES_CREATED';

-- 1) o atendimento de origem, conferido e travado (prévia e criação)
CREATE OR REPLACE FUNCTION private.brizu_recorrencia_pai(_parent_id uuid, _uid uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  _shop uuid;
  _pai record;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  SELECT a.shop_id INTO _shop FROM public.appointments a WHERE a.id = _parent_id;
  IF _shop IS NULL OR NOT (
       public.brizu_operador_da_agenda(_shop, _uid)
    OR public.brizu_profissional_do_atendimento(_parent_id, _uid)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  -- Plano Vitrine: sem agenda, sem recorrência
  IF public.brizu_recurso_liberado(_shop, 'agenda') IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PLANO_SEM_AGENDA');
  END IF;

  SELECT a.id, a.shop_id, a.status, a.starts_at, a.ends_at, a.professional_id, a.service_id,
         a.client_id, a.price, a.notes, a.recurrence_rule
    INTO _pai
    FROM public.appointments a WHERE a.id = _parent_id FOR UPDATE;
  IF NOT FOUND OR _pai.shop_id IS DISTINCT FROM _shop
     OR NOT (public.brizu_operador_da_agenda(_shop, _uid)
             OR public.brizu_profissional_do_atendimento(_parent_id, _uid)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  IF _pai.status IN ('canceled', 'no_show') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ESTADO_INVALIDO', 'status', _pai.status::text);
  END IF;
  IF _pai.service_id IS NULL OR _pai.client_id IS NULL OR _pai.professional_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INCOMPLETOS');
  END IF;
  -- uma série por atendimento: repetir o pedido não duplica as repetições
  IF _pai.recurrence_rule IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_RECORRENTE');
  END IF;
  -- pago por pacote não vira série (20261124001940, auditoria, rodadas 3 e 4)
  IF EXISTS (SELECT 1 FROM public.appointment_status_history h
              WHERE h.appointment_id = _pai.id AND h.evento = 'pacote') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_SEM_RECORRENCIA');
  END IF;
  IF coalesce(_pai.price, 0) <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PRECO_ZERO_SEM_RECORRENCIA');
  END IF;

  RETURN jsonb_build_object(
    'ok', true, 'shop_id', _pai.shop_id, 'status', _pai.status::text,
    'starts_at', _pai.starts_at, 'ends_at', _pai.ends_at,
    'professional_id', _pai.professional_id, 'service_id', _pai.service_id,
    'client_id', _pai.client_id, 'price', _pai.price, 'notes', _pai.notes);
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_recorrencia_pai(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 2) as datas da série, no fuso da loja
CREATE OR REPLACE FUNCTION private.brizu_recorrencia_datas(
  _shop_id uuid, _starts_at timestamptz, _ends_at timestamptz, _freq text, _count integer)
RETURNS TABLE(ordem integer, inicio timestamptz, fim timestamptz, ultimo_dia_do_mes boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  _tz text;
  _local timestamp;
  _novo timestamp;
  _i integer;
BEGIN
  SELECT nullif(btrim(s.timezone), '') INTO _tz FROM public.shops s WHERE s.id = _shop_id;
  IF _tz IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = _tz) THEN
    _tz := 'America/Sao_Paulo';
  END IF;
  _local := _starts_at AT TIME ZONE _tz;
  FOR _i IN 1.._count LOOP
    _novo := CASE _freq
      WHEN 'WEEKLY' THEN _local + make_interval(days => 7 * _i)
      WHEN 'BIWEEKLY' THEN _local + make_interval(days => 14 * _i)
      -- mesmo dia do mês, contado sempre a partir da data de origem (dia 31 em
      -- abril vira 30, e em maio volta a ser 31: não escorrega mês a mês)
      ELSE _local + make_interval(months => _i)
    END;
    ordem := _i;
    inicio := _novo AT TIME ZONE _tz;
    fim := inicio + (_ends_at - _starts_at);
    ultimo_dia_do_mes := _freq = 'MONTHLY' AND extract(day FROM _novo) <> extract(day FROM _local);
    RETURN NEXT;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_recorrencia_datas(uuid, timestamptz, timestamptz, text, integer) FROM PUBLIC, anon, authenticated, service_role;

-- o motivo de recusa de uma data, com feriado separado de bloqueio
CREATE OR REPLACE FUNCTION private.brizu_recorrencia_motivo(
  _shop_id uuid, _inicio timestamptz, _fim timestamptz, _erro text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
  SELECT CASE
    WHEN _erro = 'blocked' AND EXISTS (
           SELECT 1 FROM public.barber_schedule_blocks b
            WHERE b.shop_id = _shop_id AND b.professional_id IS NULL
              AND left(coalesce(b.reason, ''), 17) = 'feriado_nacional:'
              AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_inicio, _fim, '[)'))
      THEN 'feriado'
    WHEN _erro = 'blocked' THEN 'bloqueio'
    WHEN _erro = 'slot_taken' THEN 'ocupado'
    WHEN _erro = 'horario_reservado_pagamento' THEN 'reservado_pagamento'
    WHEN _erro = 'invalid_date' THEN 'passado'
    WHEN _erro IN ('fora_do_expediente', 'conflito_google') THEN _erro
    ELSE coalesce(_erro, 'indisponivel')
  END;
$$;
REVOKE ALL ON FUNCTION private.brizu_recorrencia_motivo(uuid, timestamptz, timestamptz, text) FROM PUBLIC, anon, authenticated, service_role;

-- 3) a prévia: cada data com o que conflita, decidido pelo banco, sem deixar nada
CREATE OR REPLACE FUNCTION public.brizu_prever_recorrencia(_parent_id uuid, _freq text, _count integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _pai jsonb;
  _d record;
  _res record;
  _erro1 text;
  _erro2 text;
  _avisos jsonb;
  _recusa text;
  _datas jsonb := '[]'::jsonb;
BEGIN
  IF _parent_id IS NULL OR _freq IS NULL OR _freq NOT IN ('WEEKLY', 'BIWEEKLY', 'MONTHLY')
     OR _count IS NULL OR _count < 1 OR _count > 52 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;
  _pai := private.brizu_recorrencia_pai(_parent_id, _uid);
  IF (_pai ->> 'ok')::boolean IS NOT TRUE THEN
    RETURN _pai;
  END IF;

  FOR _d IN SELECT * FROM private.brizu_recorrencia_datas(
      (_pai ->> 'shop_id')::uuid, (_pai ->> 'starts_at')::timestamptz,
      (_pai ->> 'ends_at')::timestamptz, _freq, _count) LOOP
    _erro1 := NULL; _erro2 := NULL; _avisos := '[]'::jsonb; _recusa := NULL;
    -- a mesma reserva da equipe, desfeita sempre: o subbloco termina com uma
    -- exceção própria, que desfaz o atendimento e tudo o que os gatilhos
    -- gravaram (eventos, outbox); só o resultado fica nas variáveis
    BEGIN
      SELECT * INTO _res FROM public.book_appointment_admin(
        (_pai ->> 'shop_id')::uuid, (_pai ->> 'professional_id')::uuid,
        (_pai ->> 'service_id')::uuid, (_pai ->> 'client_id')::uuid,
        _d.inicio, _d.fim, (_pai ->> 'price')::numeric, _pai ->> 'notes', false, false);
      _erro1 := CASE WHEN _res.ok IS TRUE THEN 'livre' ELSE coalesce(_res.error, 'indisponivel') END;
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'brizu_previa_desfaz';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'brizu_previa_desfaz' THEN RAISE; END IF;
    END;
    -- fora do expediente: confere também o Google, como se o expediente fosse
    -- confirmado (os dois avisos aparecem juntos)
    IF _erro1 = 'fora_do_expediente' THEN
      BEGIN
        SELECT * INTO _res FROM public.book_appointment_admin(
          (_pai ->> 'shop_id')::uuid, (_pai ->> 'professional_id')::uuid,
          (_pai ->> 'service_id')::uuid, (_pai ->> 'client_id')::uuid,
          _d.inicio, _d.fim, (_pai ->> 'price')::numeric, _pai ->> 'notes', false, true);
        _erro2 := CASE WHEN _res.ok IS TRUE THEN 'livre' ELSE coalesce(_res.error, 'indisponivel') END;
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'brizu_previa_desfaz';
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'brizu_previa_desfaz' THEN RAISE; END IF;
      END;
      _avisos := jsonb_build_array('fora_do_expediente');
      IF _erro2 = 'conflito_google' THEN
        _avisos := _avisos || jsonb_build_array('conflito_google');
      ELSIF _erro2 <> 'livre' THEN
        _recusa := private.brizu_recorrencia_motivo((_pai ->> 'shop_id')::uuid, _d.inicio, _d.fim, _erro2);
      END IF;
    ELSIF _erro1 = 'conflito_google' THEN
      _avisos := jsonb_build_array('conflito_google');
    ELSIF _erro1 <> 'livre' THEN
      _recusa := private.brizu_recorrencia_motivo((_pai ->> 'shop_id')::uuid, _d.inicio, _d.fim, _erro1);
    END IF;

    _datas := _datas || jsonb_build_array(jsonb_build_object(
      'ordem', _d.ordem, 'starts_at', _d.inicio, 'ends_at', _d.fim,
      'ultimo_dia_do_mes', _d.ultimo_dia_do_mes,
      'avisos', CASE WHEN _recusa IS NULL THEN _avisos ELSE '[]'::jsonb END,
      'recusa', _recusa));
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'freq', _freq, 'count', _count, 'datas', _datas);
END;
$$;

COMMENT ON FUNCTION public.brizu_prever_recorrencia(uuid, text, integer) IS
  'Prévia da tela Repetir: cada data da série com os avisos confirmáveis (fora do expediente, Google) ou a recusa (feriado, bloqueio, ocupado, reserva, passado), decidida pela mesma book_appointment_admin num subbloco desfeito; nada fica gravado. Mesmas permissões da criação.';
REVOKE ALL ON FUNCTION public.brizu_prever_recorrencia(uuid, text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_prever_recorrencia(uuid, text, integer) TO authenticated;

-- 5) avisos da série: UM push e (no app) UMA confirmação por WhatsApp para a
--    série inteira, nunca um por repetição. O gatilho emit_appointment_event
--    (20261124001510) pula só o canal push quando a criação da série liga a marca
--    brizu.recorrencia_em_curso (local da transação); o agendamento avulso
--    continua gravando as três linhas (realtime, google_sync, push).
-- O tipo novo de evento entra antes: o valor só é usado em execução (depois do
-- COMMIT desta migração), nunca na mesma transação.
create or replace function public.emit_appointment_event()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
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
    -- escrita de contabilidade (sync_status, last_synced_at) não é evento de
    -- negócio: sem esta guarda o handler do Google realimentava a fila sem fim
    IF (NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at)
       AND (NEW.ends_at IS NOT DISTINCT FROM OLD.ends_at)
       AND (NEW.professional_id IS NOT DISTINCT FROM OLD.professional_id)
       AND (NEW.service_id IS NOT DISTINCT FROM OLD.service_id)
       AND (NEW.client_id IS NOT DISTINCT FROM OLD.client_id)
       AND (NEW.price IS NOT DISTINCT FROM OLD.price)
       AND (NEW.notes IS NOT DISTINCT FROM OLD.notes)
    THEN
      RETURN NEW;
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
    NEW.shop_id, 'appointment', NEW.id, ev_type, NEW.version, src, correlation,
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

  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
  VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'realtime', 'PENDING',
    jsonb_build_object('appointment_id', NEW.id, 'shop_id', NEW.shop_id, 'event_type', ev_type::text));

  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
  VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'google_sync', 'PENDING',
    jsonb_build_object('appointment_id', NEW.id, 'event_type', ev_type::text));

  -- repetição criada pela tela "Repetir" (brizu_criar_recorrencia liga a marca
  -- só para a transação): sem push por repetição; a série manda UM push no fim
  -- (APPOINTMENT_SERIES_CREATED). Realtime, google_sync e o evento ficam iguais
  IF NOT (TG_OP = 'INSERT'
          AND coalesce(nullif(current_setting('brizu.recorrencia_em_curso', true), ''), 'off') = 'on') THEN
    INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
    VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'push', 'PENDING',
      jsonb_build_object('appointment_id', NEW.id, 'event_type', ev_type::text));
  END IF;

  IF ev_type = 'APPOINTMENT_STATUS_CHANGED' THEN
    -- aviso ao cliente: só quando a equipe muda (padrão 'on'); confirmação na
    -- chegada (check-in) não avisa
    IF coalesce(nullif(current_setting('brizu.avisar_cliente', true), ''), 'on') <> 'off'
       AND NEW.client_id IS NOT NULL
       AND (NEW.status = 'canceled'
            OR (NEW.status = 'confirmed' AND NEW.checked_in_at IS NULL)) THEN
      INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
      VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'whatsapp', 'PENDING',
        jsonb_build_object(
          'appointment_id', NEW.id,
          'shop_id', NEW.shop_id,
          'client_id', NEW.client_id,
          'starts_at', NEW.starts_at,
          'status', NEW.status
        ));
    END IF;
    -- vaga aberta por qualquer cancelamento de um horário em aberto
    IF NEW.status = 'canceled' AND OLD.status IN ('pending', 'confirmed') THEN
      INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
      VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'lista_espera', 'PENDING',
        jsonb_build_object(
          'appointment_id', NEW.id,
          'shop_id', NEW.shop_id,
          'slot_start', NEW.starts_at,
          'slot_end', NEW.ends_at,
          'service_id', NEW.service_id,
          'professional_id', NEW.professional_id
        ));
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 4) a criação, com as confirmações por data e a revalidação no banco
DROP FUNCTION public.brizu_criar_recorrencia(uuid, text, integer);

CREATE FUNCTION public.brizu_criar_recorrencia(
  _parent_id uuid,
  _freq text,
  _count integer,
  _confirmar_expediente_em timestamptz[] DEFAULT '{}',
  _confirmar_google_em timestamptz[] DEFAULT '{}'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _pai jsonb;
  _shop uuid;
  _d record;
  _res record;
  _criados integer := 0;
  _criadas jsonb := '[]'::jsonb;
  _pulados jsonb := '[]'::jsonb;
  _evento uuid;
BEGIN
  IF _parent_id IS NULL OR _freq IS NULL OR _freq NOT IN ('WEEKLY', 'BIWEEKLY', 'MONTHLY')
     OR _count IS NULL OR _count < 1 OR _count > 52
     OR coalesce(cardinality(_confirmar_expediente_em), 0) > 52
     OR coalesce(cardinality(_confirmar_google_em), 0) > 52 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;
  _pai := private.brizu_recorrencia_pai(_parent_id, _uid);
  IF (_pai ->> 'ok')::boolean IS NOT TRUE THEN
    RETURN _pai;
  END IF;
  _shop := (_pai ->> 'shop_id')::uuid;

  -- sem push por repetição enquanto a série é criada (ver emit_appointment_event)
  PERFORM set_config('brizu.recorrencia_em_curso', 'on', true);
  FOR _d IN SELECT * FROM private.brizu_recorrencia_datas(
      _shop, (_pai ->> 'starts_at')::timestamptz, (_pai ->> 'ends_at')::timestamptz,
      _freq, _count) LOOP
    -- o banco decide de novo (a prévia pode ter ficado velha); cada aviso só é
    -- confirmado na data que a pessoa marcou
    SELECT * INTO _res FROM public.book_appointment_admin(
      _shop, (_pai ->> 'professional_id')::uuid, (_pai ->> 'service_id')::uuid,
      (_pai ->> 'client_id')::uuid, _d.inicio, _d.fim, (_pai ->> 'price')::numeric,
      _pai ->> 'notes',
      _d.inicio = ANY (coalesce(_confirmar_google_em, '{}')),
      _d.inicio = ANY (coalesce(_confirmar_expediente_em, '{}')));
    IF _res.ok IS TRUE AND _res.appointment_id IS NOT NULL THEN
      UPDATE public.appointments
         SET recurrence_parent_id = _parent_id, recurrence_rule = 'FREQ=' || _freq
       WHERE id = _res.appointment_id;
      _criados := _criados + 1;
      _criadas := _criadas || jsonb_build_array(jsonb_build_object(
        'appointment_id', _res.appointment_id, 'starts_at', _d.inicio,
        'ultimo_dia_do_mes', _d.ultimo_dia_do_mes));
    ELSE
      _pulados := _pulados || jsonb_build_array(jsonb_build_object(
        'starts_at', _d.inicio,
        'reason', private.brizu_recorrencia_motivo(_shop, _d.inicio, _d.fim, _res.error)));
    END IF;
  END LOOP;
  -- a marca vale só para as repetições: o resto da transação volta ao normal
  PERFORM set_config('brizu.recorrencia_em_curso', 'off', true);

  -- nenhuma repetição criada: o pai NÃO fica marcado e dá para tentar de novo
  IF _criados = 0 THEN
    RETURN jsonb_build_object('ok', true, 'created', 0, 'criadas', _criadas, 'skipped', _pulados);
  END IF;

  UPDATE public.appointments
     SET recurrence_rule = 'FREQ=' || _freq || ';COUNT=' || _count
   WHERE id = _parent_id;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_parent_id, _shop, 'recorrencia', (_pai ->> 'status')::public.appointment_status,
     (_pai ->> 'status')::public.appointment_status, _uid, 'equipe', NULL,
     jsonb_build_object('freq', _freq, 'count', _count, 'criados', _criados,
                        'pulados', jsonb_array_length(_pulados)));

  -- UM push para a série (cliente e profissional, pelo atendimento de origem;
  -- sem dado pessoal no corpo: só os ids e a quantidade)
  INSERT INTO public.domain_events (
    tenant_id, aggregate_type, aggregate_id, event_type, version, source, correlation_id, payload
  ) VALUES (
    _shop, 'appointment', _parent_id, 'APPOINTMENT_SERIES_CREATED',
    (SELECT a.version FROM public.appointments a WHERE a.id = _parent_id), 'web', gen_random_uuid(),
    jsonb_build_object('appointment_id', _parent_id, 'shop_id', _shop, 'criadas', _criados)
  ) RETURNING id INTO _evento;
  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
  VALUES (_shop, _evento, 'APPOINTMENT_SERIES_CREATED', _parent_id, 'push', 'PENDING',
    jsonb_build_object('appointment_id', _parent_id, 'event_type', 'APPOINTMENT_SERIES_CREATED',
                       'criadas', _criados));

  RETURN jsonb_build_object('ok', true, 'created', _criados, 'criadas', _criadas, 'skipped', _pulados);
END;
$$;

COMMENT ON FUNCTION public.brizu_criar_recorrencia(uuid, text, integer, timestamptz[], timestamptz[]) IS
  'Cria as repetições (WEEKLY/BIWEEKLY/MONTHLY no mesmo dia do mês, 1 a 52) pela book_appointment_admin, revalidando cada data no banco; fora do expediente e Google só passam nas datas confirmadas; feriado tem motivo próprio; uma série por atendimento.';
REVOKE ALL ON FUNCTION public.brizu_criar_recorrencia(uuid, text, integer, timestamptz[], timestamptz[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_criar_recorrencia(uuid, text, integer, timestamptz[], timestamptz[]) TO authenticated;

COMMIT;
