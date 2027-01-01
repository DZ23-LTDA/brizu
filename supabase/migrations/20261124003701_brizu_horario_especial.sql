-- Horário especial de uma data: véspera, feriado, plantão (R62, B3; roteiro, item 1.701).
--
-- "Dia 24/12 abrimos das 9h às 14h" vale na grade, no link, na Sofia, na API e no banco: ninguém reserva às 15h. A linha
-- da data SUBSTITUI a da semana, inclusive abrindo um dia fechado na semana. Dia fechado (feriado ou "Outro dia fechado")
-- continua vencendo; para abrir num deles, o pedido leva "reabrir" e o dia reabre já com o horário, na mesma
-- transação (ninguém marca no intervalo). Só private.brizu_janelas_do_dia muda: a régua única (003256) e a do profissional (003700) leem dela.
--
-- Mudar o horário de uma data nunca cancela nem move atendimento: a gerência vê quem fica de fora e confirma. Data que já
-- passou não se cria, não se muda e não se remove. O motivo é anotação da equipe: a leitura do visitante não o devolve.
--
-- Desfazer: docs/deploy/rollback/20261124003701-desfaz-horario-especial.sql
-- Prova: tests/sql/horario-especial.sql e tests/sql/horario-especial-concorrencia.sh
BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1) os dados
CREATE TABLE public.brizu_horarios_especiais (
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  dia date NOT NULL,
  abre time NOT NULL,
  fecha time NOT NULL,
  pausa_inicio time,
  pausa_fim time,
  motivo text CHECK (length(motivo) <= 120),
  PRIMARY KEY (shop_id, dia),
  CONSTRAINT brizu_horarios_especiais_pausa CHECK ((pausa_inicio IS NULL) = (pausa_fim IS NULL))
);
COMMENT ON TABLE public.brizu_horarios_especiais IS
  'Horário de uma data, que substitui o da semana. fecha <= abre: termina no dia seguinte. Só brizu_salvar_dia_especial grava.';
ALTER TABLE public.brizu_horarios_especiais ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.brizu_horarios_especiais FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.brizu_horarios_especiais TO service_role;

-- a versão sobrevive à remoção: duas telas abertas nunca gravam uma por cima da outra
CREATE TABLE private.brizu_versao_do_dia_especial (
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  dia date NOT NULL,
  versao integer NOT NULL,
  PRIMARY KEY (shop_id, dia)
);
ALTER TABLE private.brizu_versao_do_dia_especial ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_versao_do_dia_especial FROM PUBLIC, anon, authenticated, service_role;

-- 2) a linha da data, se houver; senão a da semana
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
      FROM (
        SELECT e.abre, e.fecha, e.pausa_inicio, e.pausa_fim
          FROM public.brizu_horarios_especiais AS e
         WHERE e.shop_id = _shop_id AND e.dia = _dia
        UNION ALL
        SELECT h.opens_at, h.closes_at, h.break_start, h.break_end
          FROM public.business_hours AS h   -- uma linha por loja e dia (business_hours_shop_id_weekday_key)
         WHERE h.shop_id = _shop_id
           AND h.weekday = extract(dow FROM _dia)::int
           AND h.closed = false
           AND NOT EXISTS (SELECT 1 FROM public.brizu_horarios_especiais AS e
                            WHERE e.shop_id = _shop_id AND e.dia = _dia)
      ) AS l(abre, fecha, pausa_inicio, pausa_fim)
     CROSS JOIN LATERAL private.brizu_janelas_da_faixa(_tz, _dia, l.abre, l.fecha, l.pausa_inicio, l.pausa_fim) AS j;
END
$janelas$;

-- 3) a equipe lê, com o motivo; data removida volta só com a versão, para a tela poder criar de novo
CREATE FUNCTION public.brizu_dias_especiais(_shop_id uuid, _de date, _ate date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_member(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'dia', v.dia, 'versao', v.versao,
             'abre', to_char(e.abre, 'HH24:MI'), 'fecha', to_char(e.fecha, 'HH24:MI'),
             'pausa_inicio', to_char(e.pausa_inicio, 'HH24:MI'), 'pausa_fim', to_char(e.pausa_fim, 'HH24:MI'),
             'motivo', e.motivo) ORDER BY v.dia), '[]'::jsonb)
      FROM private.brizu_versao_do_dia_especial AS v
      LEFT JOIN public.brizu_horarios_especiais AS e ON e.shop_id = v.shop_id AND e.dia = v.dia
     WHERE v.shop_id = _shop_id AND v.dia BETWEEN _de AND _ate);
END;
$$;
COMMENT ON FUNCTION public.brizu_dias_especiais(uuid, date, date) IS
  'Horários especiais do período, com motivo e versão, para quem é da equipe.';
REVOKE ALL ON FUNCTION public.brizu_dias_especiais(uuid, date, date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_dias_especiais(uuid, date, date) TO authenticated;

-- 4) o visitante lê só o que a página mostra: próximos 30 dias, estabelecimento publicado, sem motivo nem versão
CREATE FUNCTION public.brizu_dias_especiais_publicos(_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_hoje date;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM dz23_public_projection.barber_catalog_profiles_scoped AS p
                  WHERE p.shop_id = _shop_id AND p.published) THEN
    RETURN '[]'::jsonb;
  END IF;
  SELECT (now() AT TIME ZONE s.timezone)::date INTO v_hoje FROM public.shops AS s WHERE s.id = _shop_id;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'dia', e.dia,
             'abre', to_char(e.abre, 'HH24:MI'), 'fecha', to_char(e.fecha, 'HH24:MI'),
             'pausa_inicio', to_char(e.pausa_inicio, 'HH24:MI'), 'pausa_fim', to_char(e.pausa_fim, 'HH24:MI'))
             ORDER BY e.dia), '[]'::jsonb)
      FROM public.brizu_horarios_especiais AS e
     WHERE e.shop_id = _shop_id
       AND e.dia BETWEEN v_hoje AND v_hoje + 30
       -- dia fechado vence: não anuncia horário num dia em que o estabelecimento não abre
       AND NOT EXISTS (SELECT 1 FROM public.barber_schedule_blocks AS b
                        WHERE b.shop_id = _shop_id AND b.professional_id IS NULL
                          AND b.reason IN ('feriado_nacional:' || e.dia, 'feriado_regional:' || e.dia,
                                           'dia_fechado:' || e.dia)));
END;
$$;
COMMENT ON FUNCTION public.brizu_dias_especiais_publicos(uuid) IS
  'Página pública: horários especiais dos próximos 30 dias de estabelecimento publicado. Sem motivo nem versão.';
REVOKE ALL ON FUNCTION public.brizu_dias_especiais_publicos(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_dias_especiais_publicos(uuid) TO anon, authenticated;

-- 5) salvar. _horario nulo: volta ao da semana. Uma função só faz a prévia e a gravação, sob as travas das reservas.
CREATE FUNCTION public.brizu_salvar_dia_especial(
  _shop_id uuid, _dia date, _horario jsonb, _versao integer, _vistos text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  c_hora constant text := '^([01][0-9]|2[0-3]):[0-5][0-9]$';
  v_tz text;
  v_motivo text;
  v_prof uuid;
  v_versao integer;
  v_cabiam uuid[];
  v_recusa jsonb;
  v_marcas text[];
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_manager(_shop_id, auth.uid()) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  IF NOT private.brizu_loja_aceita_escrita(_shop_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOMENTE_LEITURA');
  END IF;
  SELECT s.timezone INTO v_tz FROM public.shops AS s WHERE s.id = _shop_id;
  IF _dia IS NULL OR _dia < (now() AT TIME ZONE v_tz)::date THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DIA_PASSADO');
  END IF;

  -- a mesma regra do horário do estabelecimento (salvar_expediente_cas, 20261124003030)
  IF _horario IS NOT NULL THEN
    v_motivo := nullif(btrim(_horario ->> 'motivo'), '');
    IF coalesce(
         _horario ->> 'abre' ~ c_hora AND _horario ->> 'fecha' ~ c_hora
         AND (_horario ->> 'abre' <> _horario ->> 'fecha' OR _horario ->> 'fecha' = '00:00')
         AND (coalesce(_horario ->> 'pausa_inicio', _horario ->> 'pausa_fim') IS NULL
              OR (_horario ->> 'pausa_inicio' ~ c_hora AND _horario ->> 'pausa_fim' ~ c_hora
                  AND _horario ->> 'pausa_inicio' <> _horario ->> 'pausa_fim'))
         AND (v_motivo IS NULL OR length(v_motivo) <= 120), false) IS NOT TRUE THEN
      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO');
    END IF;
  END IF;

  -- duas gravações da mesma data esperam, mesmo num estabelecimento sem profissionais
  PERFORM pg_advisory_xact_lock(hashtextextended('dia-especial:' || _shop_id::text || ':' || _dia::text, 0));
  -- a trava dos dias fechados (002750) e depois a das reservas, na mesma ordem de quem fecha um dia
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_feriados:' || _shop_id::text, 0));
  FOR v_prof IN SELECT p.id FROM public.professionals AS p WHERE p.shop_id = _shop_id ORDER BY p.id LOOP
    PERFORM private.trava_profissional(v_prof);
  END LOOP;

  v_versao := coalesce((SELECT v.versao FROM private.brizu_versao_do_dia_especial AS v
                         WHERE v.shop_id = _shop_id AND v.dia = _dia), 0);
  IF _versao IS DISTINCT FROM v_versao THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MUDOU');
  END IF;
  v_marcas := ARRAY['feriado_nacional:' || _dia, 'feriado_regional:' || _dia, 'dia_fechado:' || _dia];
  -- reabrir um dia fechado é escolha explícita de quem salva, nunca efeito colateral
  IF _horario IS NOT NULL AND (_horario ->> 'reabrir') IS DISTINCT FROM 'true' AND EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks AS b
     WHERE b.shop_id = _shop_id AND b.professional_id IS NULL AND b.reason = ANY (v_marcas)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DIA_FECHADO');
  END IF;

  BEGIN
    -- só quem cabia antes; a madrugada seguinte entra porque a faixa da data pode passar da meia-noite
    SELECT array_agg(a.id) INTO v_cabiam
      FROM public.appointments AS a
     WHERE a.shop_id = _shop_id
       AND a.status IN ('pending', 'confirmed') AND a.starts_at > now()
       AND a.starts_at >= (_dia::timestamp AT TIME ZONE v_tz)
       AND a.starts_at < ((_dia + 2)::timestamp AT TIME ZONE v_tz)
       AND private.brizu_no_expediente(_shop_id, a.professional_id, a.starts_at, a.ends_at);

    IF _horario IS NULL THEN
      DELETE FROM public.brizu_horarios_especiais AS e WHERE e.shop_id = _shop_id AND e.dia = _dia;
    ELSE
      -- dentro deste bloco: se a lista de quem fica de fora recusar, o dia continua fechado
      DELETE FROM public.barber_schedule_blocks AS b
       WHERE b.shop_id = _shop_id AND b.professional_id IS NULL AND b.reason = ANY (v_marcas);
      INSERT INTO public.brizu_horarios_especiais AS e
        (shop_id, dia, abre, fecha, pausa_inicio, pausa_fim, motivo)
      VALUES (_shop_id, _dia, (_horario ->> 'abre')::time, (_horario ->> 'fecha')::time,
              (_horario ->> 'pausa_inicio')::time, (_horario ->> 'pausa_fim')::time, v_motivo)
      ON CONFLICT (shop_id, dia) DO UPDATE
        SET abre = excluded.abre, fecha = excluded.fecha, pausa_inicio = excluded.pausa_inicio,
            pausa_fim = excluded.pausa_fim, motivo = excluded.motivo;
    END IF;
    INSERT INTO private.brizu_versao_do_dia_especial AS v (shop_id, dia, versao) VALUES (_shop_id, _dia, v_versao + 1)
    ON CONFLICT (shop_id, dia) DO UPDATE SET versao = excluded.versao;

    WITH fora AS MATERIALIZED (
      SELECT a.id, a.starts_at, c.name AS cliente, sv.name AS servico, p.name AS profissional
        FROM public.appointments AS a
        LEFT JOIN public.clients AS c ON c.id = a.client_id
        LEFT JOIN public.services AS sv ON sv.id = a.service_id
        LEFT JOIN public.professionals AS p ON p.id = a.professional_id
       WHERE a.id = ANY (v_cabiam)
         AND NOT private.brizu_no_expediente(_shop_id, a.professional_id, a.starts_at, a.ends_at)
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
    IF v_recusa IS NOT NULL AND v_recusa ->> 'conferencia' IS DISTINCT FROM _vistos THEN
      RAISE EXCEPTION USING ERRCODE = 'ZB701';
    END IF;
  EXCEPTION WHEN SQLSTATE 'ZB701' THEN
    -- nada fica gravado até a gerência confirmar a lista que viu
    RETURN v_recusa;
  END;
  RETURN jsonb_build_object('ok', true, 'versao', v_versao + 1);
END;
$$;
COMMENT ON FUNCTION public.brizu_salvar_dia_especial(uuid, date, jsonb, integer, text) IS
  'Salva o horário especial de uma data ou, com _horario nulo, o remove: dona, administração e gerência. Não mexe em atendimento marcado. Códigos: SEM_PERMISSAO, SOMENTE_LEITURA, DIA_PASSADO, HORARIO, MUDOU, DIA_FECHADO, FICAM_DE_FORA.';
REVOKE ALL ON FUNCTION public.brizu_salvar_dia_especial(uuid, date, jsonb, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_salvar_dia_especial(uuid, date, jsonb, integer, text) TO authenticated;

COMMIT;
