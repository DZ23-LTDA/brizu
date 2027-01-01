-- Horário próprio de cada profissional (R62, B1; roteiro, item 1.700).
--
-- Quem começa às 13h não aparece nem é reservado às 9h: grade, link, Sofia e API. Sem horário próprio, o profissional
-- segue o do estabelecimento. Com ele, vale o que cabe NOS DOIS: a pessoa nunca abre o estabelecimento fora de hora.
--
-- professional_regular_schedule existia sem uso. Ganha trabalha e o intervalo, e fim <= início passa a ser término no dia
-- seguinte, como em business_hours. Só vale linha com trabalha preenchido: sobra de cadastro antigo continua sem efeito.
--
-- A regra "cabe no expediente" ganha o profissional (private.brizu_no_expediente com quatro argumentos), e as oito funções
-- que conferem horário passam a perguntar a ela: também o encaixe do profissional (003464), o atraso avisado (003527) e a troca
-- de serviço (003549). A reserva pública conferia ANTES de pegar a trava do profissional: agora
-- pega a trava e só então confere, senão quem esperava na fila entraria no horário que a gerência acabou de fechar.
-- O espelho em TypeScript é jornadasDoDia (src/lib/agenda/motor/resolver-dia.ts).
--
-- Mudar o horário nunca cancela nem move atendimento: a gerência vê quem fica de fora e confirma.
--
-- Desfazer: docs/deploy/rollback/20261124003700-desfaz-horario-do-profissional.sql
-- Prova: tests/sql/horario-do-profissional.sql e tests/sql/horario-do-profissional-concorrencia.sh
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

-- 1) os dados
ALTER TABLE public.professional_regular_schedule
  DROP CONSTRAINT professional_regular_schedule_check,
  ALTER COLUMN start_time DROP NOT NULL,
  ALTER COLUMN end_time DROP NOT NULL,
  ADD COLUMN trabalha boolean,
  ADD COLUMN pausa_inicio time,
  ADD COLUMN pausa_fim time,
  ADD CONSTRAINT professional_regular_schedule_horas
    CHECK (trabalha IS NOT TRUE OR (start_time IS NOT NULL AND end_time IS NOT NULL)),
  ADD CONSTRAINT professional_regular_schedule_pausa CHECK ((pausa_inicio IS NULL) = (pausa_fim IS NULL));
COMMENT ON TABLE public.professional_regular_schedule IS
  'Horário próprio do profissional: sete linhas, ou nenhuma (segue o do estabelecimento). Só brizu_salvar_horario_do_profissional grava.';
COMMENT ON COLUMN public.professional_regular_schedule.trabalha IS
  'Nulo: linha antiga, sem efeito. Falso: não trabalha neste dia da semana. end_time <= start_time: termina no dia seguinte.';

-- a versão sobrevive à volta para "igual ao do estabelecimento": duas telas abertas nunca gravam uma por cima da outra
CREATE TABLE private.brizu_versao_do_horario (
  professional_id uuid PRIMARY KEY REFERENCES public.professionals (id) ON DELETE CASCADE,
  versao integer NOT NULL
);
ALTER TABLE private.brizu_versao_do_horario ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_versao_do_horario FROM PUBLIC, anon, authenticated, service_role;

-- 2) as janelas de um dia, em instantes e sem o intervalo: a mesma conta para o estabelecimento e para o profissional
CREATE FUNCTION private.brizu_janelas_da_faixa(
  _fuso text, _dia date, _abre_as time, _fecha_as time, _pausa_inicio time, _pausa_fim time)
RETURNS TABLE(inicio timestamptz, fim timestamptz)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $janelas$
DECLARE
  _abre timestamptz;
  _fecha timestamptz;
  _pi timestamptz;
  _pf timestamptz;
BEGIN
  -- abertura igual ao fechamento (em minutos, fora 00:00) é SEM expediente (20261124003035)
  IF _abre_as IS NULL OR _fecha_as IS NULL
     OR (floor(extract(epoch FROM _fecha_as) / 60) = floor(extract(epoch FROM _abre_as) / 60)
         AND floor(extract(epoch FROM _fecha_as) / 60) <> 0) THEN
    RETURN;
  END IF;
  -- horário de parede que não existe no fuso (salto do horário de verão): o dia não vale, como no motor
  IF EXISTS (
    SELECT 1
      FROM (VALUES (_dia + _abre_as), (_dia + _fecha_as), (_dia + 1 + _fecha_as),
                   (_dia + coalesce(_pausa_inicio, _abre_as)), (_dia + 1 + coalesce(_pausa_inicio, _abre_as)),
                   (_dia + coalesce(_pausa_fim, _abre_as)), (_dia + 1 + coalesce(_pausa_fim, _abre_as)),
                   ((_dia + 1)::timestamp)) AS t(parede)
     WHERE (t.parede AT TIME ZONE _fuso) AT TIME ZONE _fuso IS DISTINCT FROM t.parede
  ) THEN
    RETURN;
  END IF;
  _abre := (_dia + _abre_as) AT TIME ZONE _fuso;
  _fecha := (_dia + _fecha_as) AT TIME ZONE _fuso;
  IF _fecha <= _abre THEN
    _fecha := (_dia + 1 + _fecha_as) AT TIME ZONE _fuso;
  END IF;
  IF _pausa_inicio IS NULL OR _pausa_fim IS NULL THEN
    RETURN QUERY SELECT _abre, _fecha;
    RETURN;
  END IF;
  _pi := (_dia + _pausa_inicio) AT TIME ZONE _fuso;
  IF _fecha > ((_dia + 1)::timestamp AT TIME ZONE _fuso) AND _pi < _abre THEN
    _pi := (_dia + 1 + _pausa_inicio) AT TIME ZONE _fuso;
  END IF;
  _pf := (_dia + _pausa_fim) AT TIME ZONE _fuso;
  IF _pf <= _pi THEN
    _pf := (_dia + 1 + _pausa_fim) AT TIME ZONE _fuso;
  END IF;
  -- o que sobra antes e depois do intervalo; intervalo fora do expediente não corta nada
  RETURN QUERY
    SELECT j.i, j.f
      FROM (VALUES (_abre, least(_pi, _fecha)), (greatest(_pf, _abre), _fecha)) AS j(i, f)
     WHERE j.f > j.i;
END
$janelas$;
REVOKE ALL ON FUNCTION private.brizu_janelas_da_faixa(text, date, time, time, time, time)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.brizu_janelas_do_dia(_shop_id uuid, _dia date)
RETURNS TABLE(inicio timestamptz, fim timestamptz)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $janelas$
DECLARE
  _tz text;
BEGIN
  SELECT nullif(pg_catalog.btrim(s.timezone), '') INTO _tz FROM public.shops AS s WHERE s.id = _shop_id;
  -- fuso vazio é erro, nunca Brasília; nome que não existe dá erro sozinho no AT TIME ZONE
  IF _tz IS NULL THEN
    RAISE EXCEPTION 'estabelecimento sem fuso' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT j.inicio, j.fim
      FROM public.business_hours AS h   -- uma linha por loja e dia (business_hours_shop_id_weekday_key)
     CROSS JOIN LATERAL private.brizu_janelas_da_faixa(_tz, _dia, h.opens_at, h.closes_at, h.break_start, h.break_end) AS j
     WHERE h.shop_id = _shop_id
       AND h.weekday = extract(dow FROM _dia)::int
       AND h.closed = false;
END
$janelas$;

-- 3) cabe no horário do estabelecimento E no do profissional?
CREATE FUNCTION private.brizu_no_expediente(
  _shop_id uuid, _professional_id uuid, _starts_at timestamptz, _ends_at timestamptz)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $exp$
DECLARE
  _tz text;
BEGIN
  IF _professional_id IS NULL OR NOT private.brizu_no_expediente(_shop_id, _starts_at, _ends_at) THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.professional_regular_schedule AS h
                  WHERE h.professional_id = _professional_id AND h.trabalha IS NOT NULL) THEN
    RETURN true;
  END IF;
  SELECT pg_catalog.btrim(s.timezone) INTO _tz FROM public.shops AS s WHERE s.id = _shop_id;
  -- os dias se emendam: quem trabalha até a meia-noite e recomeça à meia-noite trabalha direto
  RETURN coalesce((
    SELECT range_agg(tstzrange(j.inicio, j.fim, '[)')) @> tstzrange(_starts_at, _ends_at, '[)')
      FROM (SELECT (_starts_at AT TIME ZONE _tz)::date + k AS dia FROM pg_catalog.generate_series(-1, 1) AS k) AS d
      JOIN public.professional_regular_schedule AS h
        ON h.professional_id = _professional_id AND h.trabalha AND h.weekday = extract(dow FROM d.dia)::int
     CROSS JOIN LATERAL private.brizu_janelas_da_faixa(_tz, d.dia, h.start_time, h.end_time, h.pausa_inicio, h.pausa_fim) AS j
  ), false);
END
$exp$;
REVOKE ALL ON FUNCTION private.brizu_no_expediente(uuid, uuid, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

-- 4) quem grava horário pergunta pelos dois
SELECT pg_temp.trocar('public.book_appointment_admin(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,boolean,boolean)',
  'private.brizu_no_expediente(_shop_id, _starts_at, _ends_at)',
  'private.brizu_no_expediente(_shop_id, _professional_id, _starts_at, _ends_at)');
SELECT pg_temp.trocar('public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz)',
  'private.brizu_no_expediente(_shop, _starts_at, _ends)',
  'private.brizu_no_expediente(_shop, _professional_id, _starts_at, _ends)');
SELECT pg_temp.trocar('public.reschedule_appointment_safe(uuid,uuid,timestamptz,timestamptz)',
  'private.brizu_no_expediente(_shop, _starts_at, _ends_at)',
  'private.brizu_no_expediente(_shop, _professional_id, _starts_at, _ends_at)');
SELECT pg_temp.trocar('private.brizu_remarcar_nucleo(uuid,timestamptz,uuid,uuid,uuid,text)',
  'private.brizu_no_expediente(_apt.shop_id, _starts_at, _ends)',
  'private.brizu_no_expediente(_apt.shop_id, _apt.professional_id, _starts_at, _ends)');
SELECT pg_temp.trocar('public.brizu_atender_agora(uuid,uuid,uuid,text)',
  'private.brizu_no_expediente(v_loja, v_ini, v_fim)',
  'private.brizu_no_expediente(v_loja, _professional_id, v_ini, v_fim)');
SELECT pg_temp.trocar('private.brizu_conta_do_atraso(uuid,integer)',
  'private.brizu_no_expediente(v_loja, v_para, v_ate)',
  'private.brizu_no_expediente(v_loja, _professional_id, v_para, v_ate)');
SELECT pg_temp.trocar('public.brizu_trocar_servico(uuid,uuid,uuid,boolean,boolean,text,jsonb)',
  'private.brizu_no_expediente(v_loja, a.starts_at, v_fim)',
  'private.brizu_no_expediente(v_loja, a.professional_id, a.starts_at, v_fim)');
SELECT pg_temp.trocar('public.dz23_validate_public_booking(uuid,uuid,uuid,timestamptz,timestamptz)',
  'IF NOT private.brizu_no_expediente(_shop_id, _starts_at, _ends_at) THEN',
  $para$-- com a trava do profissional: quem muda o horário dele usa a mesma, e um dos dois vê o que o outro gravou (003700)
  PERFORM private.trava_profissional(_professional_id);
  IF NOT private.brizu_no_expediente(_shop_id, _professional_id, _starts_at, _ends_at) THEN$para$);

-- 5) ler: gestão e recepção veem todos; o profissional, só o dele
CREATE FUNCTION public.brizu_horarios_dos_profissionais(_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_todos boolean;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_member(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  v_todos := public.is_shop_manager(_shop_id, auth.uid())
    OR EXISTS (SELECT 1 FROM public.shop_members AS m
                WHERE m.shop_id = _shop_id AND m.user_id = auth.uid() AND m.role = 'reception');
  RETURN (
    SELECT coalesce(jsonb_agg(
             jsonb_build_object('professional_id', p.id, 'proprio', s.dias IS NOT NULL, 'versao', coalesce(v.versao, 0))
             || CASE WHEN s.dias IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('dias', s.dias) END
             ORDER BY p.name, p.id), '[]'::jsonb)
      FROM public.professionals AS p
      LEFT JOIN private.brizu_versao_do_horario AS v ON v.professional_id = p.id
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object(
                 'weekday', h.weekday, 'trabalha', h.trabalha,
                 'inicio', to_char(h.start_time, 'HH24:MI'), 'fim', to_char(h.end_time, 'HH24:MI'),
                 'pausa_inicio', to_char(h.pausa_inicio, 'HH24:MI'), 'pausa_fim', to_char(h.pausa_fim, 'HH24:MI'))
                 ORDER BY h.weekday) AS dias
          FROM public.professional_regular_schedule AS h
         WHERE h.professional_id = p.id AND h.trabalha IS NOT NULL
      ) AS s ON true
     WHERE p.shop_id = _shop_id
       AND (v_todos OR (p.user_id = auth.uid() AND p.active)));
END;
$$;
COMMENT ON FUNCTION public.brizu_horarios_dos_profissionais(uuid) IS
  'Horário próprio de cada profissional, com a versão para salvar. Gestão e recepção veem todos; o profissional, só o dele.';
REVOKE ALL ON FUNCTION public.brizu_horarios_dos_profissionais(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 6) salvar. _dias nulo: igual ao do estabelecimento. Uma função só faz a prévia e a gravação, sob a trava das reservas.
CREATE FUNCTION public.brizu_salvar_horario_do_profissional(
  _professional_id uuid, _dias jsonb, _versao integer, _vistos text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  c_hora constant text := '^([01][0-9]|2[0-3]):[0-5][0-9]$';
  v_loja uuid;
  v_valida boolean;
  v_versao integer;
  v_cabiam uuid[];
  v_recusa jsonb;
BEGIN
  SELECT p.shop_id INTO v_loja FROM public.professionals AS p WHERE p.id = _professional_id;
  IF v_loja IS NULL OR auth.uid() IS NULL OR NOT public.is_shop_manager(v_loja, auth.uid()) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  IF NOT private.brizu_loja_aceita_escrita(v_loja) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOMENTE_LEITURA');
  END IF;

  -- os sete dias, com a regra do horário do estabelecimento (salvar_expediente_cas, 20261124003030)
  IF _dias IS NOT NULL THEN
    IF jsonb_typeof(_dias) = 'array' THEN
      SELECT count(*) = 7 AND count(DISTINCT d ->> 'weekday') = 7
             AND bool_and(coalesce(
               d ->> 'weekday' ~ '^[0-6]$'
               AND (d -> 'trabalha' = 'false'::jsonb
                    OR (d -> 'trabalha' = 'true'::jsonb
                        AND d ->> 'inicio' ~ c_hora AND d ->> 'fim' ~ c_hora
                        AND (d ->> 'inicio' <> d ->> 'fim' OR d ->> 'fim' = '00:00')
                        AND (coalesce(d ->> 'pausa_inicio', d ->> 'pausa_fim') IS NULL
                             OR (d ->> 'pausa_inicio' ~ c_hora AND d ->> 'pausa_fim' ~ c_hora
                                 AND d ->> 'pausa_inicio' <> d ->> 'pausa_fim')))), false))
        INTO v_valida
        FROM jsonb_array_elements(_dias) AS d;
    END IF;
    IF v_valida IS NOT TRUE THEN
      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO');
    END IF;
  END IF;

  PERFORM private.trava_profissional(_professional_id);
  v_versao := coalesce((SELECT v.versao FROM private.brizu_versao_do_horario AS v WHERE v.professional_id = _professional_id), 0);
  IF _versao IS DISTINCT FROM v_versao THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MUDOU');
  END IF;

  BEGIN
    -- só quem cabia antes: o encaixe que já estava fora do horário não volta à lista a cada mudança
    SELECT array_agg(a.id) INTO v_cabiam
      FROM public.appointments AS a
     WHERE a.shop_id = v_loja AND a.professional_id = _professional_id
       AND a.status IN ('pending', 'confirmed') AND a.starts_at > now()
       AND private.brizu_no_expediente(v_loja, _professional_id, a.starts_at, a.ends_at);

    DELETE FROM public.professional_regular_schedule AS h WHERE h.professional_id = _professional_id;
    INSERT INTO public.professional_regular_schedule
      (professional_id, shop_id, weekday, trabalha, start_time, end_time, pausa_inicio, pausa_fim)
    SELECT _professional_id, v_loja, (d ->> 'weekday')::integer, t.sim,
           CASE WHEN t.sim THEN (d ->> 'inicio')::time END, CASE WHEN t.sim THEN (d ->> 'fim')::time END,
           CASE WHEN t.sim THEN (d ->> 'pausa_inicio')::time END, CASE WHEN t.sim THEN (d ->> 'pausa_fim')::time END
      FROM jsonb_array_elements(coalesce(_dias, '[]'::jsonb)) AS d
     CROSS JOIN LATERAL (SELECT (d ->> 'trabalha')::boolean AS sim) AS t;
    INSERT INTO private.brizu_versao_do_horario AS v (professional_id, versao) VALUES (_professional_id, v_versao + 1)
    ON CONFLICT (professional_id) DO UPDATE SET versao = excluded.versao;

    WITH fora AS MATERIALIZED (
      SELECT a.id, a.starts_at, c.name AS cliente, sv.name AS servico, p.name AS profissional
        FROM public.appointments AS a
        LEFT JOIN public.clients AS c ON c.id = a.client_id
        LEFT JOIN public.services AS sv ON sv.id = a.service_id
        LEFT JOIN public.professionals AS p ON p.id = a.professional_id
       WHERE a.id = ANY (v_cabiam)
         AND NOT private.brizu_no_expediente(v_loja, _professional_id, a.starts_at, a.ends_at)
    )
    SELECT jsonb_build_object(
             'ok', false, 'code', 'FICAM_DE_FORA',
             -- de todos, não só dos 50 mostrados, e com a hora: quem só mudou de horário faz a lista voltar
             'conferencia', md5(string_agg(f.id || ' ' || extract(epoch FROM f.starts_at), ',' ORDER BY f.id)),
             'total', count(*),
             'atendimentos', (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.starts_at, m.id)
                                FROM (SELECT * FROM fora ORDER BY starts_at, id LIMIT 50) AS m))
      INTO v_recusa
      FROM fora AS f
    HAVING count(*) > 0;
    IF v_recusa ->> 'conferencia' IS DISTINCT FROM _vistos AND v_recusa IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'ZB700';
    END IF;
  EXCEPTION WHEN SQLSTATE 'ZB700' THEN
    -- nada fica gravado até a gerência confirmar a lista que viu
    RETURN v_recusa;
  END;
  RETURN jsonb_build_object('ok', true, 'versao', v_versao + 1);
END;
$$;
COMMENT ON FUNCTION public.brizu_salvar_horario_do_profissional(uuid, jsonb, integer, text) IS
  'Salva o horário próprio do profissional (sete dias) ou, com _dias nulo, volta ao do estabelecimento: dona, administração e gerência. Não mexe em atendimento marcado. Códigos: SEM_PERMISSAO, SOMENTE_LEITURA, HORARIO, MUDOU, FICAM_DE_FORA.';
REVOKE ALL ON FUNCTION public.brizu_salvar_horario_do_profissional(uuid, jsonb, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
-- sem EXECUTE para o navegador nas duas: a tela que as usa ainda não existe (R62 B2), e é a entrega dela que abre o acesso

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
