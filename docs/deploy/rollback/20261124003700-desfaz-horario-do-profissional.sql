-- Desfaz a 20261124003700 (horário próprio de cada profissional). Desfaça antes a 20261124003701, que usa a régua com o
-- profissional, e volte o app: o motor lê as colunas que saem aqui.
-- PERDE os horários próprios: todos voltam a seguir o do estabelecimento. Para guardar, copie antes as linhas de
-- professional_regular_schedule com trabalha preenchido. Nenhum atendimento muda.
-- VOLTA A FALHA: a reserva pública volta a conferir o expediente antes de pegar a trava do profissional.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para, em vez de apagar outra entrega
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

SELECT pg_temp.trocar('public.book_appointment_admin(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,boolean,boolean)',
  'private.brizu_no_expediente(_shop_id, _professional_id, _starts_at, _ends_at)',
  'private.brizu_no_expediente(_shop_id, _starts_at, _ends_at)');
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz)',
  'private.brizu_no_expediente(_shop, _professional_id, _starts_at, _ends)',
  'private.brizu_no_expediente(_shop, _starts_at, _ends)');
SELECT pg_temp.trocar('public.reschedule_appointment_safe(uuid,uuid,timestamptz,timestamptz)',
  'private.brizu_no_expediente(_shop, _professional_id, _starts_at, _ends_at)',
  'private.brizu_no_expediente(_shop, _starts_at, _ends_at)');
SELECT pg_temp.trocar('private.brizu_remarcar_nucleo(uuid,timestamptz,uuid,uuid,uuid,text)',
  'private.brizu_no_expediente(_apt.shop_id, _apt.professional_id, _starts_at, _ends)',
  'private.brizu_no_expediente(_apt.shop_id, _starts_at, _ends)');
SELECT pg_temp.trocar('public.brizu_atender_agora(uuid,uuid,uuid,text)',
  'private.brizu_no_expediente(v_loja, _professional_id, v_ini, v_fim)',
  'private.brizu_no_expediente(v_loja, v_ini, v_fim)');
SELECT pg_temp.trocar('private.brizu_conta_do_atraso(uuid,integer)',
  'private.brizu_no_expediente(v_loja, _professional_id, v_para, v_ate)',
  'private.brizu_no_expediente(v_loja, v_para, v_ate)');
SELECT pg_temp.trocar('public.brizu_trocar_servico(uuid,uuid,uuid,boolean,boolean,text,jsonb)',
  'private.brizu_no_expediente(v_loja, a.professional_id, a.starts_at, v_fim)',
  'private.brizu_no_expediente(v_loja, a.starts_at, v_fim)');
SELECT pg_temp.trocar('public.dz23_validate_public_booking(uuid,uuid,uuid,timestamptz,timestamptz)',
  $de$-- com a trava do profissional: quem muda o horário dele usa a mesma, e um dos dois vê o que o outro gravou (003700)
  PERFORM private.trava_profissional(_professional_id);
  IF NOT private.brizu_no_expediente(_shop_id, _professional_id, _starts_at, _ends_at) THEN$de$,
  'IF NOT private.brizu_no_expediente(_shop_id, _starts_at, _ends_at) THEN');

DROP FUNCTION public.brizu_salvar_horario_do_profissional(uuid, jsonb, integer, text);
DROP FUNCTION public.brizu_horarios_dos_profissionais(uuid);
DROP FUNCTION private.brizu_no_expediente(uuid, uuid, timestamptz, timestamptz);

-- o corpo da 20261124003256
CREATE OR REPLACE FUNCTION private.brizu_janelas_do_dia(_shop_id uuid, _dia date)
RETURNS TABLE(inicio timestamptz, fim timestamptz)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $janelas$
DECLARE
  _tz text;
  _bh record;
  _abre timestamptz;
  _fecha timestamptz;
  _pi timestamptz;
  _pf timestamptz;
BEGIN
  SELECT nullif(pg_catalog.btrim(s.timezone), '') INTO _tz FROM public.shops AS s WHERE s.id = _shop_id;
  -- fuso vazio é erro, nunca Brasília; nome que não existe dá erro sozinho no AT TIME ZONE abaixo
  IF _tz IS NULL THEN
    RAISE EXCEPTION 'estabelecimento sem fuso' USING ERRCODE = '22023';
  END IF;
  SELECT h.opens_at, h.closes_at, h.break_start, h.break_end INTO _bh
    FROM public.business_hours AS h   -- uma linha por loja e dia (business_hours_shop_id_weekday_key)
   WHERE h.shop_id = _shop_id
     AND h.weekday = extract(dow FROM _dia)::int
     AND h.closed = false
     AND h.opens_at IS NOT NULL
     AND h.closes_at IS NOT NULL
     -- abertura igual ao fechamento (em minutos, fora 00:00) é SEM expediente (20261124003035)
     AND NOT (floor(extract(epoch FROM h.closes_at) / 60) = floor(extract(epoch FROM h.opens_at) / 60)
          AND floor(extract(epoch FROM h.closes_at) / 60) <> 0);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- horário de parede que não existe no fuso (salto do horário de verão): o dia não vale, como no motor
  IF EXISTS (
    SELECT 1
      FROM (VALUES (_dia + _bh.opens_at), (_dia + _bh.closes_at), (_dia + 1 + _bh.closes_at),
                   (_dia + coalesce(_bh.break_start, _bh.opens_at)), (_dia + 1 + coalesce(_bh.break_start, _bh.opens_at)),
                   (_dia + coalesce(_bh.break_end, _bh.opens_at)), (_dia + 1 + coalesce(_bh.break_end, _bh.opens_at)),
                   ((_dia + 1)::timestamp)) AS t(parede)
     WHERE (t.parede AT TIME ZONE _tz) AT TIME ZONE _tz IS DISTINCT FROM t.parede
  ) THEN
    RETURN;
  END IF;
  _abre := (_dia + _bh.opens_at) AT TIME ZONE _tz;
  _fecha := (_dia + _bh.closes_at) AT TIME ZONE _tz;
  IF _fecha <= _abre THEN
    _fecha := (_dia + 1 + _bh.closes_at) AT TIME ZONE _tz;
  END IF;
  IF _bh.break_start IS NULL OR _bh.break_end IS NULL THEN
    RETURN QUERY SELECT _abre, _fecha;
    RETURN;
  END IF;
  _pi := (_dia + _bh.break_start) AT TIME ZONE _tz;
  IF _fecha > ((_dia + 1)::timestamp AT TIME ZONE _tz) AND _pi < _abre THEN
    _pi := (_dia + 1 + _bh.break_start) AT TIME ZONE _tz;
  END IF;
  _pf := (_dia + _bh.break_end) AT TIME ZONE _tz;
  IF _pf <= _pi THEN
    _pf := (_dia + 1 + _bh.break_end) AT TIME ZONE _tz;
  END IF;
  -- o que sobra antes e depois do intervalo; intervalo fora do expediente não corta nada
  RETURN QUERY
    SELECT j.i, j.f
      FROM (VALUES (_abre, least(_pi, _fecha)), (greatest(_pf, _abre), _fecha)) AS j(i, f)
     WHERE j.f > j.i;
END
$janelas$;
DROP FUNCTION private.brizu_janelas_da_faixa(text, date, time, time, time, time);

DROP TABLE private.brizu_versao_do_horario;
-- só as linhas desta entrega: as antigas (trabalha nulo) ficam
DELETE FROM public.professional_regular_schedule WHERE trabalha IS NOT NULL;
ALTER TABLE public.professional_regular_schedule
  DROP CONSTRAINT professional_regular_schedule_horas,
  DROP CONSTRAINT professional_regular_schedule_pausa,
  DROP COLUMN trabalha,
  DROP COLUMN pausa_inicio,
  DROP COLUMN pausa_fim,
  ALTER COLUMN start_time SET NOT NULL,
  ALTER COLUMN end_time SET NOT NULL,
  ADD CONSTRAINT professional_regular_schedule_check CHECK (end_time > start_time);
COMMENT ON TABLE public.professional_regular_schedule IS NULL;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
