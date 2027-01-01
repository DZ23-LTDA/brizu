-- Bloqueio que repete toda semana (folga fixa), e a gerência passa a lançar
-- bloqueio (R62 onda 1, B2).
--
-- Antes: folga de toda segunda exigia um lançamento por semana; gerente via a
-- agenda mas o banco recusava o bloqueio dele; e um motivo digitado como
-- "gcal:..." pela API era apagado pela sincronização do Google.
--
-- Agora:
--   1. public.brizu_bloqueios_semanais guarda a repetição: dia da semana, dia
--      inteiro ou hora no relógio da loja, vale de/até (sem "até" = sem fim).
--      Só as rotinas daqui gravam; a equipe da loja lê.
--   2. as ocorrências são linhas comuns de barber_schedule_blocks (serie_id),
--      12 meses à frente. O motor de horários, o link público, a Sofia, a
--      remarcação e as reservas já leem essa tabela: nenhuma função deles muda.
--      A rotina diária brizu-bloqueios-semanais estica as que não têm fim, só do
--      ponto onde parou (materializado_ate): data removida à mão não volta.
--   3. encerrar apaga só as ocorrências que ainda não começaram; as passadas
--      ficam no histórico.
--   4. lança e remove bloqueio: dona, administração e gerência (is_shop_manager,
--      a mesma regra de fechar feriado). Recepção e profissional continuam sem.
--   5. pela API ninguém grava motivo com as marcas do sistema (gcal:,
--      feriado...:, dia_fechado:), ocorrência de série, nem bloqueio para
--      profissional de outra loja; nem apaga bloqueio que veio do Google (o
--      compromisso continua lá: quem libera é o Google, ou desconectar a agenda).
--      Reabrir feriado e dia fechado já era da gerência (20261124002750).
--
-- Nenhuma função existente é recriada.
-- Rollback: docs/deploy/rollback/20261124003180-desfaz-bloqueio-semanal.sql

BEGIN;

CREATE TABLE public.brizu_bloqueios_semanais (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  professional_id uuid REFERENCES public.professionals (id) ON DELETE CASCADE,
  dia_da_semana smallint NOT NULL CHECK (dia_da_semana BETWEEN 0 AND 6),
  inicio time,
  fim time,
  titulo text NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 1 AND 100),
  detalhe text CHECK (char_length(detalhe) <= 500),
  vale_de date NOT NULL,
  vale_ate date,
  materializado_ate date,
  encerrada_em timestamptz,
  criada_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brizu_bloqueios_semanais_horas CHECK (
    (inicio IS NULL AND fim IS NULL) OR (inicio IS NOT NULL AND fim IS NOT NULL AND fim > inicio)),
  CONSTRAINT brizu_bloqueios_semanais_periodo CHECK (vale_ate >= vale_de)
);
COMMENT ON TABLE public.brizu_bloqueios_semanais IS
  'Bloqueio de agenda que repete toda semana. dia_da_semana: 0 = domingo; inicio e fim nulos = dia inteiro, no relógio da loja. As ocorrências estão em barber_schedule_blocks (serie_id). Só brizu_criar_bloqueio_semanal e brizu_encerrar_bloqueio_semanal gravam.';
COMMENT ON COLUMN public.brizu_bloqueios_semanais.materializado_ate IS
  'Último dia já conferido: a rotina diária só cria ocorrências depois dele.';

CREATE INDEX brizu_bloqueios_semanais_loja_idx ON public.brizu_bloqueios_semanais (shop_id) WHERE encerrada_em IS NULL;
CREATE INDEX brizu_bloqueios_semanais_profissional_idx ON public.brizu_bloqueios_semanais (professional_id);

ALTER TABLE public.brizu_bloqueios_semanais ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.brizu_bloqueios_semanais FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.brizu_bloqueios_semanais TO authenticated, service_role;
CREATE POLICY "bloqueio semanal: loja le" ON public.brizu_bloqueios_semanais
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, (SELECT auth.uid())));

ALTER TABLE public.barber_schedule_blocks
  ADD COLUMN serie_id uuid REFERENCES public.brizu_bloqueios_semanais (id) ON DELETE CASCADE;
CREATE UNIQUE INDEX barber_schedule_blocks_serie_unica
  ON public.barber_schedule_blocks (serie_id, starts_at) WHERE serie_id IS NOT NULL;
COMMENT ON COLUMN public.barber_schedule_blocks.serie_id IS
  'Ocorrência de um bloqueio semanal (brizu_bloqueios_semanais). Nulo = lançamento avulso, feriado ou Google.';

-- 1) quem escreve bloqueio
DROP POLICY "owners write blocks" ON public.barber_schedule_blocks;
CREATE POLICY "gerencia escreve bloqueios" ON public.barber_schedule_blocks
  TO authenticated
  USING (public.is_shop_manager(shop_id, (SELECT auth.uid())))
  WITH CHECK (public.is_shop_manager(shop_id, (SELECT auth.uid())));

-- 2) o que a API não grava nem apaga. As rotinas do banco (feriados, Google, séries) rodam
-- como a dona das funções e o servidor como service_role: não passam por aqui.
CREATE FUNCTION private.brizu_bloqueio_pela_api()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN coalesce(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.reason ~* '^\s*gcal\s*:' THEN
      RAISE EXCEPTION 'bloqueio_do_google' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.reason ~* '^\s*(gcal|feriado\w*|dia_fechado)\s*:'
     OR (TG_OP = 'UPDATE' AND OLD.reason ~* '^\s*(gcal|feriado\w*|dia_fechado)\s*:') THEN
    RAISE EXCEPTION 'motivo_reservado' USING ERRCODE = '42501';
  END IF;
  IF (TG_OP = 'INSERT' AND NEW.serie_id IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND (NEW.serie_id IS NOT NULL OR OLD.serie_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'ocorrencia_de_serie' USING ERRCODE = '42501';
  END IF;
  IF NEW.professional_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.professionals AS p
     WHERE p.id = NEW.professional_id AND p.shop_id = NEW.shop_id) THEN
    RAISE EXCEPTION 'profissional_de_outra_loja' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_bloqueio_pela_api() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_bloqueio_pela_api
  BEFORE INSERT OR UPDATE OR DELETE ON public.barber_schedule_blocks
  FOR EACH ROW EXECUTE FUNCTION private.brizu_bloqueio_pela_api();

-- 3) as datas da repetição, no relógio da loja. No dia em que o relógio adianta,
-- a hora que não existe vale uma hora depois (regra do Postgres); se o período
-- ficar vazio, a data é pulada.
CREATE FUNCTION private.brizu_datas_do_bloqueio_semanal(
  _fuso text, _dia_da_semana smallint, _inicio time, _fim time, _de date, _ate date)
RETURNS TABLE (comeca timestamptz, termina timestamptz)
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT x.comeca, x.termina
    FROM (
      SELECT (d.dia + coalesce(_inicio, time '00:00')) AT TIME ZONE _fuso AS comeca,
             CASE WHEN _fim IS NULL THEN (d.dia + 1)::timestamp AT TIME ZONE _fuso
                  ELSE (d.dia + _fim) AT TIME ZONE _fuso END AS termina
        FROM (
          SELECT _de + ((_dia_da_semana - extract(dow FROM _de)::integer + 7) % 7) + 7 * n AS dia
            FROM generate_series(0, (_ate - _de) / 7) AS n
        ) AS d
       WHERE d.dia BETWEEN _de AND _ate
    ) AS x
   WHERE x.termina > x.comeca
$$;
REVOKE ALL ON FUNCTION private.brizu_datas_do_bloqueio_semanal(text, smallint, time, time, date, date)
  FROM PUBLIC, anon, authenticated, service_role;

-- 4) cria as ocorrências que faltam até 12 meses à frente
CREATE FUNCTION private.brizu_estender_bloqueio_semanal(_serie_id uuid)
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
REVOKE ALL ON FUNCTION private.brizu_estender_bloqueio_semanal(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 5) lançar. Devolve {ok, id, criadas} ou {ok: false, code}.
CREATE FUNCTION public.brizu_criar_bloqueio_semanal(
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
COMMENT ON FUNCTION public.brizu_criar_bloqueio_semanal(uuid, integer, text, date, uuid, time, time, text, date) IS
  'Lança um bloqueio que repete toda semana: dona, administração e gerência. Não mexe em atendimento marcado. Códigos: SEM_PERMISSAO, SOMENTE_LEITURA, PROFISSIONAL, TEXTO, PERIODO, JA_EXISTE, LIMITE.';
REVOKE ALL ON FUNCTION public.brizu_criar_bloqueio_semanal(uuid, integer, text, date, uuid, time, time, text, date)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_criar_bloqueio_semanal(uuid, integer, text, date, uuid, time, time, text, date)
  TO authenticated;

-- 6) encerrar. Vale também com a loja em somente leitura, como remover um
-- bloqueio avulso.
CREATE FUNCTION public.brizu_encerrar_bloqueio_semanal(_serie_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
  v_removidas integer;
BEGIN
  SELECT b.shop_id INTO v_loja FROM public.brizu_bloqueios_semanais AS b
   WHERE b.id = _serie_id FOR UPDATE;
  IF v_loja IS NULL OR auth.uid() IS NULL OR NOT public.is_shop_manager(v_loja, auth.uid()) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  UPDATE public.brizu_bloqueios_semanais SET encerrada_em = coalesce(encerrada_em, now()) WHERE id = _serie_id;
  DELETE FROM public.barber_schedule_blocks WHERE serie_id = _serie_id AND starts_at > now();
  GET DIAGNOSTICS v_removidas = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'removidas', v_removidas);
END;
$$;
COMMENT ON FUNCTION public.brizu_encerrar_bloqueio_semanal(uuid) IS
  'Encerra a repetição e libera as datas que ainda não começaram; as passadas ficam. Dona, administração e gerência.';
REVOKE ALL ON FUNCTION public.brizu_encerrar_bloqueio_semanal(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_encerrar_bloqueio_semanal(uuid) TO authenticated;

-- 7) quem já está marcado nas datas da repetição (a tela mostra antes de bloquear)
CREATE FUNCTION public.brizu_atendimentos_no_bloqueio_semanal(
  _shop_id uuid, _dia_da_semana integer, _vale_de date,
  _professional_id uuid DEFAULT NULL, _inicio time DEFAULT NULL, _fim time DEFAULT NULL,
  _vale_ate date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_fuso text;
  v_hoje date;
  v_ate date;
  v_resposta jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_manager(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT s.timezone INTO STRICT v_fuso FROM public.shops AS s WHERE s.id = _shop_id;
  v_hoje := (now() AT TIME ZONE v_fuso)::date;
  v_ate := least(_vale_ate, (v_hoje + interval '12 months')::date);
  WITH datas AS MATERIALIZED (
    SELECT d.comeca, d.termina
      FROM private.brizu_datas_do_bloqueio_semanal(
             v_fuso, _dia_da_semana::smallint, _inicio, _fim, greatest(_vale_de, v_hoje), v_ate) AS d
  ), marcados AS (
    SELECT a.id, a.starts_at, c.name AS cliente, sv.name AS servico, p.name AS profissional
      FROM public.appointments AS a
      LEFT JOIN public.clients AS c ON c.id = a.client_id
      LEFT JOIN public.services AS sv ON sv.id = a.service_id
      LEFT JOIN public.professionals AS p ON p.id = a.professional_id
     WHERE a.shop_id = _shop_id
       AND a.status IN ('pending', 'confirmed')
       AND a.ends_at > now()
       AND (_professional_id IS NULL OR a.professional_id = _professional_id)
       AND EXISTS (SELECT 1 FROM datas AS d WHERE d.comeca < a.ends_at AND d.termina > a.starts_at)
  )
  SELECT jsonb_build_object(
           'total', (SELECT count(*) FROM marcados),
           'atendimentos', coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.starts_at, m.id)
                                       FROM (SELECT * FROM marcados ORDER BY starts_at, id LIMIT 50) AS m), '[]'::jsonb))
    INTO v_resposta;
  RETURN v_resposta;
END;
$$;
COMMENT ON FUNCTION public.brizu_atendimentos_no_bloqueio_semanal(uuid, integer, date, uuid, time, time, date) IS
  'Atendimentos em aberto nas datas de um bloqueio semanal, até 12 meses à frente: total e os 50 primeiros. Só lê; dona, administração e gerência.';
REVOKE ALL ON FUNCTION public.brizu_atendimentos_no_bloqueio_semanal(uuid, integer, date, uuid, time, time, date)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_atendimentos_no_bloqueio_semanal(uuid, integer, date, uuid, time, time, date)
  TO authenticated;

-- 8) a rotina diária. Uma série com erro não para as outras.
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

CREATE FUNCTION public.brizu_agendar_bloqueios_semanais()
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
REVOKE ALL ON FUNCTION public.brizu_agendar_bloqueios_semanais() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_bloqueios_semanais() TO service_role;

DO $agenda$
BEGIN
  IF public.brizu_agendar_bloqueios_semanais() IS NOT TRUE
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE EXCEPTION 'rotina brizu-bloqueios-semanais não ficou agendada';
  END IF;
END $agenda$;

COMMIT;
