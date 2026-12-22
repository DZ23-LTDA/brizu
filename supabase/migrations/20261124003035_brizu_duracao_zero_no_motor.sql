-- F20 (R026), lote 3035: o motor passa a ler a MESMA regra do horário que a tela, o CHECK da 3030 e o TypeScript.
--   dia aberto com abertura IGUAL ao fechamento (exceto 00:00 às 00:00 = 24 h) não diz quando fecha: o motor o
--   trata como SEM expediente naquele dia (não agenda, não remarca). Antes, a regra "fecha <= abre = dia
--   seguinte" o lia, por acidente, como 24 h de agenda. 18:00 às 02:00 (fecha antes de abre) e 00:00 às 00:00
--   seguem como estavam.
-- Seis funções (as duas do motor abaixo e as quatro do fim do arquivo), CREATE OR REPLACE com a MESMA assinatura (nenhum grant muda, ACL idêntica); a única diferença é o
-- predicado no SELECT de business_hours do laço:
--   * private.brizu_no_expediente (2370): usada pelo painel, pacote, mover, trocar profissional e Sofia;
--   * private.brizu_remarcar_nucleo (2570): a remarcação pelo cliente e pelo link (reschedule_appointment_authorized).
-- A igualdade é conferida em MINUTOS (os escritores só mandam HH:MM; a regra em TS lê minutos): 09:00:30 contra
-- 09:00:00 também é duração zero, como no TypeScript.
-- Também nesta migração: salvar_expediente_cas passa a conferir o intervalo no compare-and-swap (ver o fim do arquivo).
-- O espelho em TypeScript é diaTemExpediente (src/lib/agenda/expediente/business-hours.ts).
-- Não altera nem apaga linha nenhuma. Antes do push: o passo 31 do pré-voo tem de estar vazio, ou a dona ciente
-- de que o dia listado deixa de agendar até ela corrigir (roteiro, item 1.25).
-- Rollback: docs/deploy/rollback/20261124003035-desfaz-duracao-zero-no-motor.sql (devolve os corpos de 2370 e 2570).
BEGIN;

-- GUARDA (achado do DeepSeek Flash): esta migração tira o agendamento do dia de abertura igual ao fechamento; ela
-- PARA, sem alterar nada, se ainda houver uma linha assim (o passo 31 do pré-voo as lista; o 31b reprova). A dona
-- corrige o horário de cada loja listada ANTES (roteiro, item 1.25).
DO $guarda$
DECLARE
  v_dias bigint;
  v_lojas bigint;
BEGIN
  SELECT count(*), count(DISTINCT bh.shop_id) INTO v_dias, v_lojas
    FROM public.business_hours bh
   WHERE NOT bh.closed
     AND bh.opens_at IS NOT NULL
     AND bh.closes_at IS NOT NULL
     AND floor(extract(epoch FROM bh.closes_at) / 60) = floor(extract(epoch FROM bh.opens_at) / 60)
     AND floor(extract(epoch FROM bh.closes_at) / 60) <> 0;
  IF v_dias > 0 THEN
    RAISE EXCEPTION 'business_hours: % dia(s) em % loja(s) com abertura igual ao fechamento; corrija o horário (passo 31 do pré-voo) antes da 3035', v_dias, v_lojas
      USING ERRCODE = '23514';
  END IF;
END
$guarda$;

CREATE OR REPLACE FUNCTION private.brizu_no_expediente(_shop_id uuid, _starts_at timestamptz, _ends_at timestamptz)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $exp$
DECLARE
  _tz text;
  _dia date;
  _bh record;
  _abre timestamptz;
  _fecha timestamptz;
  _pi timestamptz;
  _pf timestamptz;
BEGIN
  IF _shop_id IS NULL OR _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at THEN
    RETURN false;
  END IF;
  -- a MESMA regra do motor de disponibilidade e da remarcação pelo cliente
  -- (reschedule_appointment_authorized, 20261124002030): fuso da loja, o dia
  -- local do início e o anterior (expediente que passa da meia-noite), dia que
  -- não existe no fuso não vale, e o intervalo do almoço fica de fora
  SELECT nullif(pg_catalog.btrim(s.timezone), '') INTO _tz FROM public.shops AS s WHERE s.id = _shop_id;
  IF _tz IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names AS z WHERE z.name = _tz) THEN
    RETURN false;
  END IF;
  FOR _dia IN SELECT (_starts_at AT TIME ZONE _tz)::date - k FROM pg_catalog.generate_series(0, 1) AS k LOOP
    SELECT h.opens_at, h.closes_at, h.break_start, h.break_end INTO _bh
      FROM public.business_hours AS h
     WHERE h.shop_id = _shop_id
       AND h.weekday = extract(dow FROM _dia)::int
       AND h.closed = false
       AND h.opens_at IS NOT NULL
       AND h.closes_at IS NOT NULL
       AND NOT (floor(extract(epoch FROM h.closes_at) / 60) = floor(extract(epoch FROM h.opens_at) / 60)
            AND floor(extract(epoch FROM h.closes_at) / 60) <> 0);
    CONTINUE WHEN NOT FOUND;
    CONTINUE WHEN EXISTS (
      SELECT 1
        FROM (VALUES (_dia + _bh.opens_at), (_dia + _bh.closes_at), (_dia + 1 + _bh.closes_at),
                     (_dia + coalesce(_bh.break_start, _bh.opens_at)), (_dia + 1 + coalesce(_bh.break_start, _bh.opens_at)),
                     (_dia + coalesce(_bh.break_end, _bh.opens_at)), (_dia + 1 + coalesce(_bh.break_end, _bh.opens_at)),
                     ((_dia + 1)::timestamp)) AS t(parede)
       WHERE (t.parede AT TIME ZONE _tz) AT TIME ZONE _tz IS DISTINCT FROM t.parede
    );
    _abre := (_dia + _bh.opens_at) AT TIME ZONE _tz;
    _fecha := (_dia + _bh.closes_at) AT TIME ZONE _tz;
    IF _fecha <= _abre THEN
      _fecha := (_dia + 1 + _bh.closes_at) AT TIME ZONE _tz;
    END IF;
    CONTINUE WHEN _starts_at < _abre OR _ends_at > _fecha;
    IF _bh.break_start IS NOT NULL AND _bh.break_end IS NOT NULL THEN
      _pi := (_dia + _bh.break_start) AT TIME ZONE _tz;
      IF _fecha > ((_dia + 1)::timestamp AT TIME ZONE _tz) AND _pi < _abre THEN
        _pi := (_dia + 1 + _bh.break_start) AT TIME ZONE _tz;
      END IF;
      _pf := (_dia + _bh.break_end) AT TIME ZONE _tz;
      IF _pf <= _pi THEN
        _pf := (_dia + 1 + _bh.break_end) AT TIME ZONE _tz;
      END IF;
      CONTINUE WHEN tstzrange(_pi, _pf, '[)') && tstzrange(_starts_at, _ends_at, '[)');
    END IF;
    RETURN true;
  END LOOP;
  RETURN false;
END
$exp$;

CREATE OR REPLACE FUNCTION private.brizu_remarcar_nucleo(
  _appointment_id uuid,
  _starts_at timestamptz,
  _shop uuid,
  _prof uuid,
  _uid uuid,
  _link text
) RETURNS TABLE(ok boolean, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _motivo text;
  _apt record;
  _ends timestamptz;
  _p record;
  _horas numeric;
  _tz text;
  _dia date;
  _bh record;
  _abre timestamptz;
  _fecha timestamptz;
  _pi timestamptz;
  _pf timestamptz;
  _no_expediente boolean := false;
BEGIN
  -- ORDEM DAS TRAVAS (F26, etapa 3a): a trava do profissional ANTES da linha
  -- do atendimento, como na remarcação da Sofia (reschedule_appointment_safe)
  -- e nas reservas. Com a linha primeiro, o cliente e a Sofia remarcando o
  -- mesmo atendimento se esperavam em cruz e o Postgres derrubava um deles
  -- (40P01). O profissional vem da leitura sem trava acima; conferido de novo
  -- com a linha presa logo abaixo.
  PERFORM private.trava_profissional(_prof);

  SELECT a.id, a.shop_id, a.client_id, a.agendado_por, a.professional_id, a.status, a.starts_at, a.ends_at
    INTO _apt
    FROM public.appointments AS a
   WHERE a.id = _appointment_id
     FOR UPDATE;
  -- autorização inteira de novo com a linha travada
  IF NOT FOUND OR _apt.shop_id IS DISTINCT FROM _shop
     -- quem pode: o cliente logado, ou o link que ainda vale para ESTE horário
     OR NOT (CASE WHEN _link IS NULL
                  THEN public.eh_agendamento_do_usuario(_apt.client_id, _apt.agendado_por)
                  ELSE private.brizu_horario_do_hash(_link) IS NOT DISTINCT FROM _appointment_id
             END) THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  -- plano da loja: o cliente logado pela regra estreita (dz23_can_write lê
  -- dz23_plan_state, que não devolve linha para o cliente, e o barrava mesmo na
  -- loja ativa; 20261124002570); o link roda como servidor (dz23_can_write
  -- libera) e tem o plano conferido abaixo, com o motivo próprio
  IF (CASE WHEN _link IS NULL THEN private.brizu_loja_aceita_escrita(_shop)
           ELSE public.dz23_can_write(_shop) END) IS NOT TRUE THEN
    RETURN QUERY SELECT false, 'shop_read_only'::text; RETURN;
  END IF;
  -- a equipe trocou o profissional entre a leitura e a trava: a trava pega não
  -- é a do profissional atual. Pegar a outra agora (com a linha presa) traria
  -- o impasse de volta; o cliente tenta de novo
  IF _apt.professional_id IS DISTINCT FROM _prof THEN
    RETURN QUERY SELECT false, 'try_again'::text; RETURN;
  END IF;
  -- só agendamento em aberto E ainda por acontecer (um atendimento que já
  -- passou não é "ressuscitado" para o futuro)
  IF _apt.status NOT IN ('pending', 'confirmed') OR _apt.starts_at <= now() THEN
    RETURN QUERY SELECT false, 'already_closed'::text; RETURN;
  END IF;
  -- pelo link: começou, loja sem plano, pago online, janela ou limite, com a
  -- linha presa (dz23_can_write acima libera o servidor: o plano é conferido aqui)
  IF _link IS NOT NULL THEN
    _motivo := private.brizu_motivo_para_nao_remarcar(_appointment_id);
    IF _motivo IS NOT NULL THEN
      RETURN QUERY SELECT false, _motivo; RETURN;
    END IF;
  END IF;

  -- a duração é a do agendamento (não vem da tela); agendamento gravado com
  -- duração zero ou negativa (dado torto) não é remarcado
  IF _apt.ends_at IS NULL OR _apt.ends_at <= _apt.starts_at THEN
    RETURN QUERY SELECT false, 'invalid_time'::text; RETURN;
  END IF;
  _ends := _starts_at + (_apt.ends_at - _apt.starts_at);
  -- sem tolerância: o novo início tem de estar no futuro (o horário atual
  -- passa: o status acima já garante que ele é futuro)
  IF _starts_at <= now() THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;

  -- expediente da loja (20261124002030): a MESMA regra do motor de
  -- disponibilidade; o cliente não remarca para fora dele
  SELECT nullif(btrim(s.timezone), '') INTO _tz FROM public.shops AS s WHERE s.id = _apt.shop_id;
  IF _tz IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names AS z WHERE z.name = _tz) THEN
    RETURN QUERY SELECT false, 'outside_business_hours'::text; RETURN;
  END IF;
  -- o dia local do início e o anterior (expediente que passa da meia-noite)
  FOR _dia IN SELECT (_starts_at AT TIME ZONE _tz)::date - k FROM generate_series(0, 1) AS k LOOP
    SELECT h.opens_at, h.closes_at, h.break_start, h.break_end INTO _bh
      FROM public.business_hours AS h
     WHERE h.shop_id = _apt.shop_id
       AND h.weekday = extract(dow FROM _dia)::int
       AND h.closed = false
       AND h.opens_at IS NOT NULL
       AND h.closes_at IS NOT NULL
       AND NOT (floor(extract(epoch FROM h.closes_at) / 60) = floor(extract(epoch FROM h.opens_at) / 60)
            AND floor(extract(epoch FROM h.closes_at) / 60) <> 0);   -- uma linha por loja e dia (business_hours_shop_id_weekday_key)
    CONTINUE WHEN NOT FOUND;
    -- horário de parede que não existe no fuso (salto do horário de verão):
    -- o dia não vale, como no motor (zonedLocalEpoch devolve null). Hoje o
    -- fuso é único e sem horário de verão (shops_timezone_unico_chk); a regra
    -- fica igual dos dois lados mesmo assim (auditoria 002030, rodada 1)
    CONTINUE WHEN EXISTS (
      SELECT 1
        FROM (VALUES (_dia + _bh.opens_at), (_dia + _bh.closes_at), (_dia + 1 + _bh.closes_at),
                     (_dia + coalesce(_bh.break_start, _bh.opens_at)), (_dia + 1 + coalesce(_bh.break_start, _bh.opens_at)),
                     (_dia + coalesce(_bh.break_end, _bh.opens_at)), (_dia + 1 + coalesce(_bh.break_end, _bh.opens_at)),
                     ((_dia + 1)::timestamp)) AS t(parede)
       WHERE (t.parede AT TIME ZONE _tz) AT TIME ZONE _tz IS DISTINCT FROM t.parede
    );
    _abre := (_dia + _bh.opens_at) AT TIME ZONE _tz;
    _fecha := (_dia + _bh.closes_at) AT TIME ZONE _tz;
    IF _fecha <= _abre THEN
      _fecha := (_dia + 1 + _bh.closes_at) AT TIME ZONE _tz;
    END IF;
    CONTINUE WHEN _starts_at < _abre OR _ends > _fecha;
    IF _bh.break_start IS NOT NULL AND _bh.break_end IS NOT NULL THEN
      _pi := (_dia + _bh.break_start) AT TIME ZONE _tz;
      IF _fecha > ((_dia + 1)::timestamp AT TIME ZONE _tz) AND _pi < _abre THEN
        _pi := (_dia + 1 + _bh.break_start) AT TIME ZONE _tz;
      END IF;
      _pf := (_dia + _bh.break_end) AT TIME ZONE _tz;
      IF _pf <= _pi THEN
        _pf := (_dia + 1 + _bh.break_end) AT TIME ZONE _tz;
      END IF;
      CONTINUE WHEN tstzrange(_pi, _pf, '[)') && tstzrange(_starts_at, _ends, '[)');
    END IF;
    _no_expediente := true;
    EXIT;
  END LOOP;
  IF NOT _no_expediente THEN
    RETURN QUERY SELECT false, 'outside_business_hours'::text; RETURN;
  END IF;
  -- mesmo horário: nada muda (DEPOIS do expediente: a regra vale para todo
  -- horário que o cliente manda, auditoria 002030, rodada 1)
  IF _starts_at = _apt.starts_at THEN
    RETURN QUERY SELECT true, NULL::text; RETURN;
  END IF;

  -- prazo da política: dentro da janela gratuita antes do horário ATUAL, não
  -- remarca (a remarcação não pode fugir da taxa de cancelamento)
  -- (FOUND, não "_p IS NOT NULL": um registro com qualquer coluna nula daria
  -- falso e pularia o prazo)
  _horas := extract(epoch FROM (_apt.starts_at - now())) / 3600.0;
  SELECT * INTO _p FROM public.barber_cancellation_policies WHERE shop_id = _apt.shop_id LIMIT 1;
  IF FOUND AND coalesce(_p.enabled, false)
     AND _horas < coalesce(_p.free_window_hours, 0) THEN
    RETURN QUERY SELECT false, 'reschedule_window_closed'::text; RETURN;
  END IF;

  -- choque de horário: já sob a mesma trava consultiva do profissional da
  -- gerência e das reservas (pega antes da linha; movimentos e reservas se
  -- enfileiram)
  IF EXISTS (
    SELECT 1 FROM public.appointments AS o
     WHERE o.professional_id = _apt.professional_id
       AND o.id <> _appointment_id
       AND o.status NOT IN ('canceled', 'no_show')
       AND tstzrange(o.starts_at, o.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;
  -- horário segurado por uma reserva viva (hold_slot, sob a mesma trava do
  -- profissional), de QUALQUER pessoa, inclusive o próprio cliente: a reserva
  -- dele é de OUTRO agendamento que ele está pagando, e remarcar este por cima
  -- daria dois atendimentos no mesmo horário (decisão do orquestrador,
  -- 2026-12-10). Relógio de agora: a reserva pode ter vencido na espera da trava
  IF EXISTS (
    SELECT 1 FROM public.appointment_holds AS h
     WHERE h.professional_id = _apt.professional_id
       AND h.expires_at > clock_timestamp()
       AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'horario_reservado_pagamento'::text; RETURN;
  END IF;
  -- agenda externa do profissional (Google): o motor da lista conta como
  -- ocupado, o banco também (como book_appointment_safe, 20261124001610;
  -- auditoria 002030, rodada 3)
  IF EXISTS (
    SELECT 1 FROM public.calendar_busy_blocks AS g
     WHERE g.professional_id = _apt.professional_id
       AND g.start_time < _ends AND g.end_time > _starts_at
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks AS b
     WHERE b.shop_id = _apt.shop_id
       AND (b.professional_id IS NULL OR b.professional_id = _apt.professional_id)
       AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'blocked'::text; RETURN;
  END IF;

  BEGIN
    UPDATE public.appointments
       SET starts_at = _starts_at, ends_at = _ends, updated_at = now(),
           -- quem e quando, nos dois caminhos (pelo link não há usuário)
           rescheduled_at = now(), rescheduled_by = _uid
     WHERE id = _appointment_id;
  EXCEPTION
    -- última barreira: a restrição appointments_no_overlap
    WHEN exclusion_violation THEN
      RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_appointment_id, _apt.shop_id, 'horario', _apt.status, _apt.status, _uid, 'cliente',
     CASE WHEN _link IS NOT NULL THEN 'link' END,
     jsonb_build_object(
       'de', jsonb_build_object('starts_at', _apt.starts_at, 'ends_at', _apt.ends_at),
       'para', jsonb_build_object('starts_at', _starts_at, 'ends_at', _ends)));

  IF _link IS NOT NULL THEN
    UPDATE private.brizu_links_do_horario SET remarcacoes = remarcacoes + 1
     WHERE token_hash = decode(_link, 'hex');
  END IF;

  RETURN QUERY SELECT true, NULL::text;
END;
$$;

-- salvar_expediente_cas (3030) com o intervalo também no compare-and-swap (achado do DeepSeek Flash: atualização
-- perdida entre duas telas). Mesma assinatura e ACL; só o WHERE do UPDATE mudou.
create or replace function public.salvar_expediente_cas(_shop_id uuid, _dias jsonb)
returns void
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
declare
  d jsonb;
  n integer;
  conflitos text[] := '{}';
begin
  -- quem não pode gravar o expediente desta loja recebe 42501 (e não um falso
  -- "mudou em outra tela"): mesma regra da política de business_hours
  -- coalesce: NULL (sem usuário, loja inexistente) também é "sem permissão"
  if not coalesce(public.is_shop_manager(_shop_id, auth.uid()) and public.dz23_can_write(_shop_id), false) then
    raise exception 'expediente: sem permissão para esta loja' using errcode = '42501';
  end if;
  if _dias is null or jsonb_typeof(_dias) <> 'array' or jsonb_array_length(_dias) > 7 then
    raise exception 'expediente: _dias deve ser uma lista de até 7 dias' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(_dias) e(v)
     where jsonb_typeof(v -> 'weekday') is distinct from 'number'
        or (v ->> 'weekday') !~ '^[0-6]$'
        or jsonb_typeof(v -> 'closed') is distinct from 'boolean'
        or coalesce(v ->> 'opens_at', '') !~ '^(([01][0-9]|2[0-3]):[0-5][0-9])?$'
        or coalesce(v ->> 'closes_at', '') !~ '^(([01][0-9]|2[0-3]):[0-5][0-9])?$'
        -- dia aberto precisa dos dois horários
        or ((v ->> 'closed') = 'false' and (coalesce(v ->> 'opens_at', '') = '' or coalesce(v ->> 'closes_at', '') = ''))
        -- "antes" é objeto (com closed booleano) ou nulo
        or jsonb_typeof(coalesce(v -> 'antes', 'null'::jsonb)) not in ('object', 'null')
        or (jsonb_typeof(v -> 'antes') = 'object'
            and jsonb_typeof(v -> 'antes' -> 'closed') is distinct from 'boolean')
  ) or (
    select count(distinct v ->> 'weekday') <> count(*) from jsonb_array_elements(_dias) e(v)
  ) then
    raise exception 'expediente: cada dia precisa de weekday 0-6 (sem repetir), closed booleano e horas HH:MM' using errcode = '22023';
  end if;
  -- F20: dia aberto com abertura IGUAL ao fechamento (exceto 00:00/00:00 = 24 h) não diz quando fecha: recusa
  -- com código próprio (BH422) e a lista dos dias, para a tela apontar o campo. Fechar DEPOIS da meia-noite
  -- (fecha antes de abre, ex.: 18:00 às 02:00) é válido: o motor trata o fechamento como o dia seguinte.
  if exists (
    select 1 from jsonb_array_elements(_dias) e(v)
     where (v ->> 'closed') = 'false'
       and (v ->> 'opens_at') = (v ->> 'closes_at')
       and (v ->> 'closes_at') <> '00:00'
  ) then
    raise exception 'expediente_duracao_zero:%',
      (select string_agg(v ->> 'weekday', ',' order by (v ->> 'weekday')::int)
         from jsonb_array_elements(_dias) e(v)
        where (v ->> 'closed') = 'false'
          and (v ->> 'opens_at') = (v ->> 'closes_at')
          and (v ->> 'closes_at') <> '00:00')
      using errcode = 'BH422';
  end if;
  -- intervalo (opcional): só muda quando o dia traz break_start/break_end (a tela de Funcionamento); precisa de
  -- início E fim (ou nenhum dos dois), no formato HH:MM, e diferentes. Sem as chaves, o intervalo NÃO é tocado
  -- (a tela de Configurações não mexe nele).
  -- as chaves do intervalo vêm as DUAS ou nenhuma: só uma deixaria um intervalo órfão (o motor só vale com as duas pontas)
  if exists (select 1 from jsonb_array_elements(_dias) e(v) where (v ? 'break_start') <> (v ? 'break_end')) then
    raise exception 'expediente: break_start e break_end vêm juntos' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(_dias) e(v)
     where (v ? 'break_start' or v ? 'break_end')
       and (
         coalesce(v ->> 'break_start', '') !~ '^(([01][0-9]|2[0-3]):[0-5][0-9])?$'
         or coalesce(v ->> 'break_end', '') !~ '^(([01][0-9]|2[0-3]):[0-5][0-9])?$'
         or (coalesce(v ->> 'break_start', '') = '') <> (coalesce(v ->> 'break_end', '') = '')
         or (coalesce(v ->> 'break_start', '') <> '' and (v ->> 'break_start') = (v ->> 'break_end'))
       )
  ) then
    raise exception 'expediente: o intervalo precisa de início e fim diferentes (HH:MM), ou nenhum dos dois' using errcode = '22023';
  end if;
  for d in select value from jsonb_array_elements(_dias) loop
    if jsonb_typeof(d -> 'antes') = 'object' then
      update public.business_hours bh
         set opens_at = nullif(d ->> 'opens_at', '')::time,
             closes_at = nullif(d ->> 'closes_at', '')::time,
             closed = (d ->> 'closed')::boolean,
             break_start = case when d ? 'break_start' then nullif(d ->> 'break_start', '')::time else bh.break_start end,
             break_end = case when d ? 'break_end' then nullif(d ->> 'break_end', '')::time else bh.break_end end
       where bh.shop_id = _shop_id
         and bh.weekday = (d ->> 'weekday')::smallint
         and bh.closed is not distinct from coalesce((d -> 'antes' ->> 'closed')::boolean, false)
         and to_char(bh.opens_at, 'HH24:MI') is not distinct from nullif(d -> 'antes' ->> 'open', '')
         and to_char(bh.closes_at, 'HH24:MI') is not distinct from nullif(d -> 'antes' ->> 'close', '')
         -- o intervalo também entra na conferência QUANDO o dia o traz (a tela de Funcionamento): senão outra tela
         -- que mudou só o intervalo teria a alteração apagada sem aviso (atualização perdida). Sem as chaves
         -- (a tela de Configurações), o intervalo não é conferido nem tocado; e um "antes" sem as chaves do intervalo (a tela
         -- ANTIGA, na janela do deploy) também não o confere, para não dar BH409 falso.
         and (not (d ? 'break_start') or not ((d -> 'antes') ? 'break_start')
              or (to_char(bh.break_start, 'HH24:MI') is not distinct from nullif(d -> 'antes' ->> 'break_start', '')
                  and to_char(bh.break_end, 'HH24:MI') is not distinct from nullif(d -> 'antes' ->> 'break_end', '')));
    else
      insert into public.business_hours (shop_id, weekday, opens_at, closes_at, closed, break_start, break_end)
      values (
        _shop_id,
        (d ->> 'weekday')::smallint,
        nullif(d ->> 'opens_at', '')::time,
        nullif(d ->> 'closes_at', '')::time,
        (d ->> 'closed')::boolean,
        nullif(d ->> 'break_start', '')::time,
        nullif(d ->> 'break_end', '')::time
      )
      on conflict (shop_id, weekday) do nothing;
    end if;
    get diagnostics n = row_count;
    if n = 0 then
      conflitos := conflitos || (d ->> 'weekday');
    end if;
  end loop;
  if cardinality(conflitos) > 0 then
    raise exception 'expediente_conflito:%', array_to_string(conflitos, ',') using errcode = 'BH409';
  end if;
end;
$$;

REVOKE ALL ON FUNCTION public.salvar_expediente_cas(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.salvar_expediente_cas(uuid, jsonb) TO authenticated;

-- As outras funções VIGENTES que DECIDEM (achadas pela varredura do catálogo, pg_get_functiondef de tudo que lê
-- opens_at/closes_at em public e private): a validação da reserva pública, a prontidão da loja e as duas do
-- onboarding. Todas CREATE OR REPLACE com a mesma assinatura (ACL e COMMENT ficam). As que só EXIBEM ou GRAVAM
-- (projecao_expediente, read_beauty_onboarding_schedule, create_*_shop, seed_default_business_hours) não mudam.

CREATE OR REPLACE FUNCTION public.dz23_validate_public_booking(_shop_id uuid, _professional_id uuid, _service_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone)
 RETURNS TABLE(reason text, authoritative_price numeric, authoritative_duration_minutes integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  _timezone text;
  _service record;
  _hours record;
  _local_start timestamp without time zone;
  _local_end timestamp without time zone;
  _open_local timestamp without time zone;
  _close_local timestamp without time zone;
  _break_start_local timestamp without time zone;
  _break_end_local timestamp without time zone;
  _weekday smallint;
BEGIN
  SELECT sh.timezone
  INTO _timezone
  FROM public.shops sh
  WHERE sh.id = _shop_id
    AND sh.marketplace_visible = true
    AND sh.plan_status = 'active'
    AND sh.bookings_enabled = true
  FOR KEY SHARE;

  IF NOT FOUND OR NOT public.dz23_shop_ready_for_booking(_shop_id) THEN
    RETURN QUERY SELECT 'shop_not_ready_for_booking'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  IF _timezone IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_timezone_names tz WHERE tz.name = _timezone
  ) THEN
    RETURN QUERY SELECT 'shop_timezone_invalid'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  SELECT sv.price, sv.duration_minutes
  INTO _service
  FROM public.services sv
  WHERE sv.id = _service_id
    AND sv.shop_id = _shop_id
    AND sv.active = true
    AND sv.public_visible = true
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'service_not_found'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  PERFORM 1
  FROM public.professionals p
  WHERE p.id = _professional_id
    AND p.shop_id = _shop_id
    AND p.active = true
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'professional_required'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  PERFORM 1
  FROM public.professional_services ps
  WHERE ps.shop_id = _shop_id
    AND ps.professional_id = _professional_id
    AND ps.service_id = _service_id
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'professional_service_mismatch'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  IF _starts_at IS NULL OR _ends_at IS NULL
     OR _starts_at <= now() OR _ends_at <= _starts_at
     OR _starts_at > now() + interval '90 days' THEN
    RETURN QUERY SELECT 'invalid_window'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  -- Compare the exact instant: rounding minutes accepts +/-29 seconds of
  -- client-controlled duration and violates the authoritative service window.
  IF _ends_at IS DISTINCT FROM (_starts_at + make_interval(mins => _service.duration_minutes)) THEN
    RETURN QUERY SELECT 'duration_mismatch'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  _local_start := _starts_at AT TIME ZONE _timezone;
  _local_end := _ends_at AT TIME ZONE _timezone;
  _weekday := extract(dow FROM _local_start)::smallint;

  SELECT bh.opens_at, bh.closes_at, bh.break_start, bh.break_end, bh.closed
  INTO _hours
  FROM public.business_hours bh
  WHERE bh.shop_id = _shop_id AND bh.weekday = _weekday
  FOR KEY SHARE;

  -- F20 (3035): abertura igual ao fechamento (em minutos, fora 00:00) é SEM expediente, como no motor
  IF NOT FOUND OR _hours.closed OR _hours.opens_at IS NULL OR _hours.closes_at IS NULL
     OR (floor(extract(epoch FROM _hours.closes_at) / 60) = floor(extract(epoch FROM _hours.opens_at) / 60)
         AND floor(extract(epoch FROM _hours.closes_at) / 60) <> 0) THEN
    RETURN QUERY SELECT 'outside_business_hours'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  _open_local := date_trunc('day', _local_start) + _hours.opens_at;
  _close_local := date_trunc('day', _local_start) + _hours.closes_at;
  IF _hours.closes_at <= _hours.opens_at THEN
    _close_local := _close_local + interval '1 day';
  END IF;

  IF _local_start < _open_local OR _local_end > _close_local THEN
    RETURN QUERY SELECT 'outside_business_hours'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  IF _hours.break_start IS NOT NULL AND _hours.break_end IS NOT NULL THEN
    _break_start_local := date_trunc('day', _local_start) + _hours.break_start;
    IF _hours.break_start < _hours.opens_at THEN
      _break_start_local := _break_start_local + interval '1 day';
    END IF;
    _break_end_local := date_trunc('day', _local_start) + _hours.break_end;
    IF _hours.break_end <= _hours.break_start OR _hours.break_end < _hours.opens_at THEN
      _break_end_local := _break_end_local + interval '1 day';
    END IF;
    IF _local_start < _break_end_local AND _local_end > _break_start_local THEN
      RETURN QUERY SELECT 'outside_business_hours'::text, NULL::numeric, NULL::integer;
      RETURN;
    END IF;
  END IF;

  RETURN QUERY SELECT NULL::text, _service.price, _service.duration_minutes;
END;
$function$;

CREATE OR REPLACE FUNCTION public.shop_ready_for_bookings(_shop_id uuid)
 RETURNS TABLE(ready boolean, missing text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_missing text[] := '{}';
  v_name text; v_slug text; v_plan_status text;
  v_bookings_enabled boolean; v_ready boolean;
  v_address text; v_city text;
BEGIN
  SELECT s.name, s.slug, s.plan_status, s.bookings_enabled, s.address, s.city
    INTO v_name, v_slug, v_plan_status, v_bookings_enabled, v_address, v_city
  FROM public.shops s WHERE s.id = _shop_id;

  IF NOT FOUND THEN
    v_missing := array_append(v_missing, 'shop_not_found');
    ready := false; missing := v_missing; RETURN NEXT; RETURN;
  END IF;

  IF v_name IS NULL OR length(trim(v_name)) < 2 THEN
    v_missing := array_append(v_missing, 'business_not_configured');
  END IF;
  IF coalesce(nullif(btrim(v_address),''), nullif(btrim(v_city),'')) IS NULL THEN
    v_missing := array_append(v_missing, 'no_location');
  END IF;
  IF v_plan_status <> 'active' THEN
    v_missing := array_append(v_missing, 'plan_not_active');
  END IF;
  -- Vitrine (sem plano pago nem teste ativo): sem agendamento online
  IF NOT private.brizu_recurso_liberado(_shop_id, 'link_agendamento') THEN
    v_missing := array_append(v_missing, 'plan_no_online_booking');
  END IF;
  IF NOT coalesce(v_bookings_enabled, false) THEN
    v_missing := array_append(v_missing, 'bookings_disabled');
  END IF;
  IF v_slug IS NULL OR v_slug !~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$' THEN
    v_missing := array_append(v_missing, 'invalid_slug');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.services sv
    WHERE sv.shop_id = _shop_id AND sv.active = true AND sv.public_visible = true
  ) THEN
    v_missing := array_append(v_missing, 'no_public_active_service');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals p
    WHERE p.shop_id = _shop_id AND p.active = true
  ) THEN
    v_missing := array_append(v_missing, 'no_active_professional');
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.professional_services ps
    JOIN public.services sv
      ON sv.id = ps.service_id AND sv.shop_id = ps.shop_id
    JOIN public.professionals p
      ON p.id = ps.professional_id AND p.shop_id = ps.shop_id
    WHERE ps.shop_id = _shop_id
      AND sv.active = true AND sv.public_visible = true
      AND p.active = true
  ) THEN
    v_missing := array_append(v_missing, 'no_bookable_service_professional');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.business_hours bh
    WHERE bh.shop_id = _shop_id
      AND bh.closed = false
      AND bh.opens_at IS NOT NULL
      AND bh.closes_at IS NOT NULL
      -- F20 (3035): abertura igual ao fechamento (em minutos, fora 00:00) não é dia com expediente
      AND NOT (floor(extract(epoch FROM bh.closes_at) / 60) = floor(extract(epoch FROM bh.opens_at) / 60)
               AND floor(extract(epoch FROM bh.closes_at) / 60) <> 0)
  ) THEN
    v_missing := array_append(v_missing, 'no_valid_schedule');
  END IF;

  v_ready := cardinality(v_missing) = 0;
  ready := v_ready; missing := v_missing; RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION public.barber_onboarding_readiness(_shop_id uuid)
 RETURNS TABLE(ready boolean, missing text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _shop public.shops%ROWTYPE;
  _canonical_ready boolean;
  _missing text[];
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;

  SELECT s.* INTO _shop
    FROM public.shops AS s
   WHERE s.id = _shop_id
     AND s.owner_id = _uid
     AND s.business_type = 'barbearia';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'barber shop not owned by caller' USING ERRCODE = '42501';
  END IF;

  SELECT canonical.ready, canonical.missing
    INTO _canonical_ready, _missing
    FROM public.shop_ready_for_bookings(_shop_id) AS canonical;

  _missing := coalesce(_missing, ARRAY[]::text[]);

  IF nullif(btrim(coalesce(_shop.phone, '')), '') IS NULL
     OR nullif(btrim(coalesce(_shop.address, '')), '') IS NULL
     OR nullif(btrim(coalesce(_shop.city, '')), '') IS NULL
     OR nullif(btrim(coalesce(_shop.state, '')), '') IS NULL
     OR nullif(btrim(coalesce(_shop.timezone, '')), '') IS NULL THEN
    _missing := array_append(_missing, 'business_contact_incomplete');
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.professional_services AS ps
      JOIN public.services AS s
        ON s.id = ps.service_id AND s.shop_id = ps.shop_id
      JOIN public.professionals AS p
        ON p.id = ps.professional_id AND p.shop_id = ps.shop_id
     WHERE ps.shop_id = _shop_id
       AND s.active = true
       AND s.public_visible = true
       AND p.active = true
  ) THEN
    _missing := array_append(_missing, 'no_bookable_service_assignment');
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.business_hours AS h
     WHERE h.shop_id = _shop_id
       AND h.closed = false
       AND h.opens_at IS NOT NULL
       AND h.closes_at IS NOT NULL
       -- F20 (3035): era "abre < fecha", uma regra escondida que recusava fechar depois da meia-noite (18:00 às
       -- 02:00) e à meia-noite (09:00 às 00:00); agora a regra única: só abertura igual ao fechamento não vale
       AND NOT (floor(extract(epoch FROM h.closes_at) / 60) = floor(extract(epoch FROM h.opens_at) / 60)
                AND floor(extract(epoch FROM h.closes_at) / 60) <> 0)
  ) THEN
    IF NOT ('no_valid_schedule' = ANY(_missing)) THEN
      _missing := array_append(_missing, 'no_valid_schedule');
    END IF;
  END IF;

  ready := cardinality(_missing) = 0;
  missing := _missing;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION public.complete_beauty_onboarding(_shop_id uuid)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _shop public.shops%ROWTYPE;
  _evidence uuid;
  _completed_at timestamptz;
  _ready boolean;
  _missing text[];
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;

  -- Match the fixed lock order used by the Beauty onboarding writers before
  -- taking the shop row lock. This prevents completion from validating a
  -- service, professional assignment or schedule that another transaction is
  -- concurrently making non-bookable.
  PERFORM pg_advisory_xact_lock(hashtextextended('beauty-services:' || _shop_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('beauty-team:' || _shop_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('beauty-schedule:' || _shop_id::text, 0));

  SELECT s.*
    INTO _shop
    FROM public.shops AS s
   WHERE s.id = _shop_id
     AND s.owner_id = _uid
     AND s.business_type IN ('salao', 'estetica')
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'beauty shop not owned by caller' USING ERRCODE = '42501';
  END IF;

  IF length(btrim(coalesce(_shop.name, ''))) < 2
     OR nullif(btrim(coalesce(_shop.phone, '')), '') IS NULL
     OR nullif(btrim(coalesce(_shop.address, '')), '') IS NULL
     OR nullif(btrim(coalesce(_shop.city, '')), '') IS NULL
     OR nullif(btrim(coalesce(_shop.state, '')), '') IS NULL
     OR nullif(btrim(coalesce(_shop.timezone, '')), '') IS NULL
     OR _shop.plan_status IS DISTINCT FROM 'active'
     OR NOT coalesce(_shop.bookings_enabled, false)
     OR _shop.slug IS NULL
     OR length(_shop.slug) NOT BETWEEN 3 AND 48
     OR _shop.slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'beauty onboarding requirements are incomplete' USING ERRCODE = '22023';
  END IF;

  SELECT s.id
    INTO _evidence
    FROM public.services AS s
   WHERE s.shop_id = _shop_id
     AND s.active = true
     AND s.public_visible = true
   ORDER BY s.id
   LIMIT 1
   FOR KEY SHARE;
  IF _evidence IS NULL THEN
    RAISE EXCEPTION 'beauty onboarding requires a public active service' USING ERRCODE = '22023';
  END IF;

  _evidence := NULL;
  SELECT p.id
    INTO _evidence
    FROM public.professionals AS p
   WHERE p.shop_id = _shop_id
     AND p.active = true
   ORDER BY p.id
   LIMIT 1
   FOR KEY SHARE;
  IF _evidence IS NULL THEN
    RAISE EXCEPTION 'beauty onboarding requires an active professional' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
    FROM public.professional_services AS ps
    JOIN public.services AS s
      ON s.id = ps.service_id AND s.shop_id = ps.shop_id
    JOIN public.professionals AS p
      ON p.id = ps.professional_id AND p.shop_id = ps.shop_id
   WHERE ps.shop_id = _shop_id
     AND s.active = true
     AND s.public_visible = true
     AND p.active = true
   LIMIT 1
   FOR KEY SHARE OF ps, s, p;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'beauty onboarding requires a bookable service assignment' USING ERRCODE = '22023';
  END IF;

  _evidence := NULL;
  SELECT h.id
    INTO _evidence
    FROM public.business_hours AS h
   WHERE h.shop_id = _shop_id
     AND h.closed = false
     AND h.opens_at IS NOT NULL
     AND h.closes_at IS NOT NULL
     -- F20 (3035): abertura igual ao fechamento (em minutos, fora 00:00) não é dia com expediente
     AND NOT (floor(extract(epoch FROM h.closes_at) / 60) = floor(extract(epoch FROM h.opens_at) / 60)
              AND floor(extract(epoch FROM h.closes_at) / 60) <> 0)
   ORDER BY h.id
   LIMIT 1
   FOR KEY SHARE;
  IF _evidence IS NULL THEN
    RAISE EXCEPTION 'beauty onboarding requires an open business day' USING ERRCODE = '22023';
  END IF;

  SELECT readiness.ready, readiness.missing
    INTO _ready, _missing
    FROM public.shop_ready_for_bookings(_shop_id) AS readiness;
  IF NOT coalesce(_ready, false) THEN
    RAISE EXCEPTION 'beauty onboarding requirements are incomplete: %', coalesce(_missing, ARRAY[]::text[])
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.shops AS s
     SET onboarding_completed_at = coalesce(s.onboarding_completed_at, statement_timestamp())
   WHERE s.id = _shop_id
   RETURNING s.onboarding_completed_at INTO _completed_at;

  RETURN _completed_at;
END;
$function$;

COMMIT;
