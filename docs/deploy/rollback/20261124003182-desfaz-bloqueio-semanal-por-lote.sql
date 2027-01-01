-- Rollback da 20261124003182 (rotina por repetição e lançamento que devolve quem ficou embaixo).
-- Ordem OBRIGATÓRIA: primeiro volte o app, que chama brizu_criar_bloqueio; só então rode este SQL. Depois, regere a
-- ACL do corte (scripts/cutover/gerar-reconciliar-acl-funcoes.sql). Nenhum bloqueio muda.
-- **Volta a rotina que segura as reservas de todos os estabelecimentos até o fim.**
BEGIN;

DROP PROCEDURE public.brizu_estender_bloqueios_semanais();
DROP FUNCTION public.brizu_criar_bloqueio(uuid, timestamptz, timestamptz, text, uuid, text);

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
  RETURN jsonb_build_object('ok', true, 'id', v_id, 'criadas', v_criadas);
END;
$$;

CREATE FUNCTION public.brizu_estender_bloqueios_semanais()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_id uuid;
  v_total integer := 0;
BEGIN
  FOR v_id IN
    SELECT b.id FROM public.brizu_bloqueios_semanais AS b
     WHERE b.encerrada_em IS NULL
       AND (b.materializado_ate IS NULL OR b.vale_ate IS NULL OR b.materializado_ate < b.vale_ate)
     ORDER BY b.id
  LOOP
    BEGIN
      v_total := v_total + private.brizu_estender_bloqueio_semanal(v_id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'bloqueio semanal % não estendido: % %', v_id, SQLSTATE, SQLERRM;
    END;
  END LOOP;
  RETURN v_total;
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_estender_bloqueios_semanais() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_estender_bloqueios_semanais() TO service_role;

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
    'SELECT public.brizu_estender_bloqueios_semanais();'
  );
  RETURN true;
END;
$$;

SELECT public.brizu_agendar_bloqueios_semanais();

COMMIT;

NOTIFY pgrst, 'reload schema';
