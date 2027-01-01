-- F27, fatia 7: medição de retorno no painel da dona.
--
-- 1) Passos do agendamento contados SEM dado pessoal: uma linha por loja, dia
--    (no fuso da loja) e passo, com o total. Nada de IP, navegador ou sessão.
-- 2) brizu_medicao_de_retorno: devolve só totais (volta em 60 dias e passos),
--    só para quem gerencia a loja.
-- 3) marketplace_analytics: a gravação passa a ser só do servidor. A política
--    "MA: anyone can insert" (com o INSERT de authenticated) deixava qualquer
--    pessoa logada inventar evento de qualquer loja ou guardar o que quisesse
--    na tabela. anon citado na política nunca teve o privilégio de tabela.
--
-- Volta em 60 dias: clientes com atendimento concluído entre 150 e 60 dias atrás
-- (quem já teve os 60 dias para voltar); voltou quem tem outro, em outro dia, até
-- 60 dias depois do primeiro dessa janela.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS private.brizu_passos_do_agendamento (
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  dia date NOT NULL,
  passo text NOT NULL CHECK (passo IN (
    'booking_started', 'service_selected', 'professional_selected',
    'date_selected', 'time_selected', 'booking_completed'
  )),
  total bigint NOT NULL DEFAULT 0 CHECK (total >= 0),
  PRIMARY KEY (shop_id, dia, passo)
);
REVOKE ALL ON private.brizu_passos_do_agendamento FROM PUBLIC, anon, authenticated;

-- só o servidor conta (o endpoint limita a frequência antes de chamar)
CREATE OR REPLACE FUNCTION public.brizu_contar_passo(_shop_id uuid, _passo text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  INSERT INTO private.brizu_passos_do_agendamento AS p (shop_id, dia, passo, total)
  SELECT s.id,
         (now() AT TIME ZONE coalesce(nullif(btrim(s.timezone), ''), 'America/Sao_Paulo'))::date,
         _passo, 1
    FROM public.shops s
   WHERE s.id = _shop_id
  ON CONFLICT (shop_id, dia, passo) DO UPDATE SET total = p.total + 1;
$$;
REVOKE ALL ON FUNCTION public.brizu_contar_passo(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_contar_passo(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.brizu_medicao_de_retorno(_shop_id uuid, _dias integer DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _fuso text;
  _hoje date;
  _periodo integer := least(greatest(coalesce(_dias, 30), 1), 366);
  _clientes integer;
  _voltaram integer;
BEGIN
  IF NOT coalesce(public.brizu_gerencia_da_loja(_shop_id, auth.uid()), false) THEN
    RAISE EXCEPTION 'só quem gerencia a loja vê a medição' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(nullif(btrim(s.timezone), ''), 'America/Sao_Paulo') INTO _fuso
    FROM public.shops s WHERE s.id = _shop_id;
  _hoje := (now() AT TIME ZONE _fuso)::date;

  WITH dias AS (
    SELECT DISTINCT a.client_id AS ficha, (a.starts_at AT TIME ZONE _fuso)::date AS dia
      FROM public.appointments a
     WHERE a.shop_id = _shop_id AND a.status = 'completed' AND a.client_id IS NOT NULL
       AND a.starts_at >= ((_hoje - 150)::timestamp AT TIME ZONE _fuso)
       AND a.starts_at <= now()
  ),
  coorte AS (
    SELECT d.ficha, min(d.dia) AS primeiro
      FROM dias d
     WHERE d.dia <= _hoje - 60
     GROUP BY d.ficha
  )
  SELECT count(DISTINCT c.ficha), count(DISTINCT v.ficha)
    INTO _clientes, _voltaram
    FROM coorte c
    LEFT JOIN dias v
      ON v.ficha = c.ficha AND v.dia > c.primeiro AND v.dia <= c.primeiro + 60;

  RETURN jsonb_build_object(
    'clientes', _clientes,
    'voltaram', _voltaram,
    'passos', coalesce((
      SELECT jsonb_object_agg(t.passo, t.total)
        FROM (
          SELECT p.passo, sum(p.total) AS total
            FROM private.brizu_passos_do_agendamento p
           WHERE p.shop_id = _shop_id AND p.dia > _hoje - _periodo
           GROUP BY p.passo
        ) t
    ), '{}'::jsonb)
  );
END $$;
REVOKE ALL ON FUNCTION public.brizu_medicao_de_retorno(uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_medicao_de_retorno(uuid, integer)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.brizu_medicao_de_retorno(uuid, integer) IS
  'Totais de volta em 60 dias e de passos do agendamento (F27-7). Só a gerência da loja.';

DROP POLICY IF EXISTS "MA: anyone can insert" ON public.marketplace_analytics;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.marketplace_analytics FROM anon, authenticated;

COMMIT;
