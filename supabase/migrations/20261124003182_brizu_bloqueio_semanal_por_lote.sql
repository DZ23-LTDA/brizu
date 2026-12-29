-- Acertos do bloqueio de agenda (3180), depois do ataque independente de 25/12.
--
-- Antes: a rotina diária passava todos os estabelecimentos numa transação só e pegava a trava das reservas de cada
-- profissional mesmo sem data a criar; as reservas de todos esperavam a rotina inteira. E uma reserva que entrasse
-- entre a prévia e o "Bloquear" ficava embaixo do bloqueio sem ninguém avisar.
--
-- Agora:
--   1. a trava só é pedida quando há data nova;
--   2. a rotina é um procedimento que confirma repetição por repetição: a trava sai junto. Se cair no meio, o que
--      já foi confirmado fica, e a rodada seguinte completa de onde cada uma parou (materializado_ate), sem duplicar;
--   3. lançar devolve os atendimentos que ficaram embaixo, lidos com a trava tomada. O bloqueio avulso ganha rotina
--      própria (brizu_criar_bloqueio), com a mesma trava; antes o app gravava direto, sem ela.
-- Rollback: docs/deploy/rollback/20261124003182-desfaz-bloqueio-semanal-por-lote.sql

BEGIN;

CREATE OR REPLACE FUNCTION private.brizu_estender_bloqueio_semanal(_serie_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_serie public.brizu_bloqueios_semanais;
  v_fuso text;
  v_hoje date;
  v_ate date;
  v_prof uuid;
  v_criadas integer;
BEGIN
  SELECT * INTO v_serie FROM public.brizu_bloqueios_semanais WHERE id = _serie_id FOR UPDATE;
  IF NOT FOUND OR v_serie.encerrada_em IS NOT NULL THEN
    RETURN 0;
  END IF;
  SELECT s.timezone INTO STRICT v_fuso FROM public.shops AS s WHERE s.id = v_serie.shop_id;
  v_hoje := (now() AT TIME ZONE v_fuso)::date;
  v_ate := least(v_serie.vale_ate, (v_hoje + interval '12 months')::date);
  IF v_ate <= v_serie.materializado_ate THEN
    RETURN 0;
  END IF;
  -- sem data nova a criar, nem trava nem gravação: o horizonte anda um dia por dia, e a repetição cai num só deles
  IF NOT EXISTS (
    SELECT 1 FROM private.brizu_datas_do_bloqueio_semanal(
             v_fuso, v_serie.dia_da_semana, v_serie.inicio, v_serie.fim,
             greatest(v_serie.vale_de, v_serie.materializado_ate + 1), v_ate) AS d
     WHERE d.termina > now()) THEN
    RETURN 0;
  END IF;
  -- a trava das reservas (private.trava_profissional). Quem lança já a tem; a
  -- rotina diária só TENTA: com reserva em andamento, a série fica para amanhã
  -- (faltam 12 meses para a data) e ninguém espera em ciclo.
  FOR v_prof IN
    SELECT p.id FROM public.professionals AS p
     WHERE p.shop_id = v_serie.shop_id AND (v_serie.professional_id IS NULL OR p.id = v_serie.professional_id)
     ORDER BY p.id
  LOOP
    IF NOT pg_try_advisory_xact_lock(hashtextextended('booking-professional:' || v_prof::text, 0)) THEN
      RETURN 0;
    END IF;
  END LOOP;
  INSERT INTO public.barber_schedule_blocks
    (shop_id, professional_id, starts_at, ends_at, title, reason, serie_id)
  SELECT v_serie.shop_id, v_serie.professional_id, d.comeca, d.termina, v_serie.titulo, v_serie.detalhe, v_serie.id
    FROM private.brizu_datas_do_bloqueio_semanal(
           v_fuso, v_serie.dia_da_semana, v_serie.inicio, v_serie.fim,
           greatest(v_serie.vale_de, v_serie.materializado_ate + 1), v_ate) AS d
   WHERE d.termina > now()
  ON CONFLICT (serie_id, starts_at) WHERE serie_id IS NOT NULL DO NOTHING;
  GET DIAGNOSTICS v_criadas = ROW_COUNT;
  UPDATE public.brizu_bloqueios_semanais SET materializado_ate = v_ate WHERE id = _serie_id;
  RETURN v_criadas;
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_criar_bloqueio_semanal(
  _shop_id uuid, _dia_da_semana integer, _titulo text, _vale_de date,
  _professional_id uuid DEFAULT NULL, _inicio time DEFAULT NULL, _fim time DEFAULT NULL,
  _detalhe text DEFAULT NULL, _vale_ate date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_hoje date;
  v_id uuid;
  v_prof uuid;
  v_criadas integer;
  v_titulo text := btrim(coalesce(_titulo, ''));
  v_detalhe text := nullif(btrim(coalesce(_detalhe, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_manager(_shop_id, auth.uid()) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  IF NOT private.brizu_loja_aceita_escrita(_shop_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOMENTE_LEITURA');
  END IF;
  IF _professional_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.professionals AS p WHERE p.id = _professional_id AND p.shop_id = _shop_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL');
  END IF;
  IF char_length(v_titulo) NOT BETWEEN 1 AND 100 OR char_length(v_detalhe) > 500
     OR v_detalhe ~* '^\s*(gcal|feriado\w*|dia_fechado)\s*:' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TEXTO');
  END IF;
  SELECT (now() AT TIME ZONE s.timezone)::date INTO STRICT v_hoje FROM public.shops AS s WHERE s.id = _shop_id;
  IF _dia_da_semana IS NULL OR _dia_da_semana NOT BETWEEN 0 AND 6
     OR _vale_de IS NULL OR _vale_de < v_hoje OR _vale_ate < _vale_de
     OR (_inicio IS NULL) <> (_fim IS NULL) OR _fim <= _inicio THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PERIODO');
  END IF;

  -- um lançamento por vez na loja: dois toques não criam duas séries iguais
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_bloqueio_semanal:' || _shop_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.brizu_bloqueios_semanais AS b
     WHERE b.shop_id = _shop_id AND b.encerrada_em IS NULL
       AND b.professional_id IS NOT DISTINCT FROM _professional_id
       AND b.dia_da_semana = _dia_da_semana
       AND b.inicio IS NOT DISTINCT FROM _inicio AND b.fim IS NOT DISTINCT FROM _fim
       AND daterange(b.vale_de, b.vale_ate, '[]') && daterange(_vale_de, _vale_ate, '[]')) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_EXISTE');
  END IF;
  IF (SELECT count(*) FROM public.brizu_bloqueios_semanais AS b
       WHERE b.shop_id = _shop_id AND b.encerrada_em IS NULL
         AND (b.vale_ate IS NULL OR b.vale_ate >= v_hoje)) >= 200 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LIMITE');
  END IF;

  -- as travas das reservas, na ordem dos dias fechados (20261124002750): a reserva
  -- em andamento termina antes, e a próxima já enxerga a folga
  FOR v_prof IN
    SELECT p.id FROM public.professionals AS p
     WHERE p.shop_id = _shop_id AND (_professional_id IS NULL OR p.id = _professional_id)
     ORDER BY p.id
  LOOP
    PERFORM private.trava_profissional(v_prof);
  END LOOP;

  BEGIN
    INSERT INTO public.brizu_bloqueios_semanais
      (shop_id, professional_id, dia_da_semana, inicio, fim, titulo, detalhe, vale_de, vale_ate)
    VALUES (_shop_id, _professional_id, _dia_da_semana, _inicio, _fim, v_titulo, v_detalhe, _vale_de, _vale_ate)
    RETURNING id INTO v_id;
    v_criadas := private.brizu_estender_bloqueio_semanal(v_id);
    IF v_criadas = 0 THEN
      RAISE EXCEPTION USING ERRCODE = 'ZB180';
    END IF;
  EXCEPTION WHEN SQLSTATE 'ZB180' THEN
    -- nenhuma data cai no período (ou só daqui a mais de um ano): nada fica gravado
    RETURN jsonb_build_object('ok', false, 'code', 'PERIODO');
  END;
  -- com as travas tomadas: inclui a reserva que entrou depois da prévia
  RETURN jsonb_build_object('ok', true, 'id', v_id, 'criadas', v_criadas,
    'marcados', public.brizu_atendimentos_no_bloqueio_semanal(
      _shop_id, _dia_da_semana, _vale_de, _professional_id, _inicio, _fim, _vale_ate));
END;
$$;

CREATE FUNCTION public.brizu_criar_bloqueio(
  _shop_id uuid, _starts_at timestamptz, _ends_at timestamptz, _titulo text,
  _professional_id uuid DEFAULT NULL, _detalhe text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_prof uuid;
  v_id uuid;
  v_marcados jsonb;
  v_titulo text := btrim(coalesce(_titulo, ''));
  v_detalhe text := nullif(btrim(coalesce(_detalhe, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_manager(_shop_id, auth.uid()) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  IF NOT private.brizu_loja_aceita_escrita(_shop_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOMENTE_LEITURA');
  END IF;
  IF _professional_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.professionals AS p WHERE p.id = _professional_id AND p.shop_id = _shop_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL');
  END IF;
  IF char_length(v_titulo) NOT BETWEEN 1 AND 100 OR char_length(v_detalhe) > 500
     OR v_detalhe ~* '^\s*(gcal|feriado\w*|dia_fechado)\s*:' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TEXTO');
  END IF;
  -- até 366 dias, com a hora que a mudança de horário pode somar
  IF _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at OR _ends_at <= now()
     OR _ends_at - _starts_at > interval '8785 hours' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PERIODO');
  END IF;

  FOR v_prof IN
    SELECT p.id FROM public.professionals AS p
     WHERE p.shop_id = _shop_id AND (_professional_id IS NULL OR p.id = _professional_id)
     ORDER BY p.id
  LOOP
    PERFORM private.trava_profissional(v_prof);
  END LOOP;

  -- com a trava tomada: dois toques não deixam dois bloqueios iguais, em que remover um mantém o horário fechado
  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks AS b
     WHERE b.shop_id = _shop_id AND b.professional_id IS NOT DISTINCT FROM _professional_id AND b.serie_id IS NULL
       AND b.starts_at = _starts_at AND b.ends_at = _ends_at AND b.title = v_titulo
       AND b.reason IS NOT DISTINCT FROM v_detalhe) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_EXISTE');
  END IF;
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title, reason)
  VALUES (_shop_id, _professional_id, _starts_at, _ends_at, v_titulo, v_detalhe)
  RETURNING id INTO v_id;

  WITH marcados AS (
    SELECT a.id, a.starts_at, c.name AS cliente, sv.name AS servico, p.name AS profissional
      FROM public.appointments AS a
      LEFT JOIN public.clients AS c ON c.id = a.client_id
      LEFT JOIN public.services AS sv ON sv.id = a.service_id
      LEFT JOIN public.professionals AS p ON p.id = a.professional_id
     WHERE a.shop_id = _shop_id
       AND a.status IN ('pending', 'confirmed')
       AND a.ends_at > _starts_at AND a.starts_at < _ends_at
       AND (_professional_id IS NULL OR a.professional_id = _professional_id)
  )
  SELECT jsonb_build_object(
           'total', (SELECT count(*) FROM marcados),
           'atendimentos', coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.starts_at, m.id)
                                       FROM (SELECT * FROM marcados ORDER BY starts_at, id LIMIT 50) AS m), '[]'::jsonb))
    INTO v_marcados;
  RETURN jsonb_build_object('ok', true, 'id', v_id, 'marcados', v_marcados);
END;
$$;
COMMENT ON FUNCTION public.brizu_criar_bloqueio(uuid, timestamptz, timestamptz, text, uuid, text) IS
  'Lança um bloqueio de agenda de um período: dona, administração e gerência. Devolve os atendimentos que ficaram embaixo, sem mexer neles. Códigos: SEM_PERMISSAO, SOMENTE_LEITURA, PROFISSIONAL, TEXTO, PERIODO, JA_EXISTE.';
REVOKE ALL ON FUNCTION public.brizu_criar_bloqueio(uuid, timestamptz, timestamptz, text, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_criar_bloqueio(uuid, timestamptz, timestamptz, text, uuid, text) TO authenticated;

-- A rotina diária. Procedimento com COMMIT não aceita SECURITY DEFINER nem SET: roda com o papel do agendador
-- (postgres), por isso ninguém mais o executa, e todo nome leva o esquema.
DROP FUNCTION public.brizu_estender_bloqueios_semanais();
CREATE PROCEDURE public.brizu_estender_bloqueios_semanais()
LANGUAGE plpgsql
AS $$
DECLARE
  v_id uuid;
BEGIN
  FOREACH v_id IN ARRAY ARRAY(
    SELECT b.id FROM public.brizu_bloqueios_semanais AS b
     WHERE b.encerrada_em IS NULL
       AND (b.materializado_ate IS NULL OR b.vale_ate IS NULL OR b.materializado_ate < b.vale_ate)
     ORDER BY b.id)
  LOOP
    -- uma repetição com erro não para as outras
    BEGIN
      PERFORM private.brizu_estender_bloqueio_semanal(v_id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'bloqueio semanal % não estendido: % %', v_id, SQLSTATE, SQLERRM;
    END;
    -- solta a trava das reservas desta antes de passar à próxima
    COMMIT;
  END LOOP;
END;
$$;
COMMENT ON PROCEDURE public.brizu_estender_bloqueios_semanais() IS
  'Rotina diária: cria as datas que faltam dos bloqueios semanais, confirmando repetição por repetição. Só o agendador (postgres) executa, com CALL e fora de transação.';
REVOKE ALL ON PROCEDURE public.brizu_estender_bloqueios_semanais() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_agendar_bloqueios_semanais()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE WARNING 'brizu_agendar_bloqueios_semanais: pg_cron ausente; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-bloqueios-semanais') THEN
    PERFORM cron.unschedule('brizu-bloqueios-semanais');
  END IF;
  PERFORM cron.schedule(
    'brizu-bloqueios-semanais',
    '7 5 * * *',
    'CALL public.brizu_estender_bloqueios_semanais();'
  );
  RETURN true;
END;
$$;

DO $agenda$
BEGIN
  IF public.brizu_agendar_bloqueios_semanais() IS NOT TRUE
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE EXCEPTION 'rotina brizu-bloqueios-semanais não ficou agendada';
  END IF;
END $agenda$;

COMMIT;

NOTIFY pgrst, 'reload schema';
