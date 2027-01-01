-- PLANO-BRIZU R63 (Financeiro): o mês passa a ser somado no banco.
--
-- Antes: /admin/financeiro lia os 500 lançamentos mais recentes e somava no navegador. Um salão
-- com mais de 500 lançamentos no mês via receita, despesa e resultado menores, sem aviso.
--
-- Agora, duas rotinas só da dona (42501 para os outros), que devolvem um jsonb (uma linha só, que o
-- corte de 1.000 linhas da API não alcança):
-- 1. brizu_financeiro_do_mes(_shop_id): receitas, despesas e o total por categoria.
-- 2. brizu_financeiro_lancamentos(...): uma página de lançamentos, do mais novo para o mais
--    antigo, com o cursor da próxima.
--
-- O mês é o corrente no relógio da loja (shops.timezone), do primeiro ao último dia. A tela antiga
-- não tinha fim: um lançamento com data de um mês seguinte entrava no "mês atual".
-- As duas só leem finance_entries, o livro da loja: nenhuma refaz receita a partir de atendimento
-- ou de comanda.
--
-- Régua da dona: Recebimentos, Pagamentos e a receita pela Sofia ainda exigiam a dona PRINCIPAL; o
-- sócio (membro com papel owner) abria as telas e era recusado. Passam para brizu_dona_da_loja, a
-- mesma das telas e da 20261124003146. O corpo é o da 20261124002180, da 20261124002680 e, em Pagamentos, da
-- 20261124003149; muda só a autorização (na entrada e dentro da leitura). A ex-dona não volta a ler: na
-- troca, a 20261124003158 a tira da equipe.
--
-- Percentual de comissão: o banco aceitava NaN, Infinity e 1000 em professionals e services, e o
-- gatilho da conclusão calculava a comissão com isso. A tela já limita de 0 a 100; agora o banco
-- também. NOT VALID: vale para o que for gravado daqui em diante e não trava por dado antigo.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.brizu_financeiro_do_mes(_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_mes date;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'financeiro: restrito à dona da loja' USING ERRCODE = '42501';
  END IF;
  SELECT date_trunc('month', statement_timestamp() AT TIME ZONE s.timezone)::date
    INTO v_mes
    FROM public.shops s WHERE s.id = _shop_id;

  RETURN (
    WITH por_categoria AS (
      -- receita e despesa nunca se somam, nem quando apontam para a mesma categoria
      SELECT f.category_id, f.kind, sum(f.amount_cents)::bigint AS total
        FROM public.finance_entries f
       WHERE f.shop_id = _shop_id
         AND f.entry_date >= v_mes
         AND f.entry_date < (v_mes + interval '1 month')::date
       GROUP BY f.category_id, f.kind
    )
    SELECT jsonb_build_object(
             'receitas_centavos', coalesce(sum(p.total) FILTER (WHERE p.kind = 'income'), 0)::bigint,
             'despesas_centavos', coalesce(sum(p.total) FILTER (WHERE p.kind = 'expense'), 0)::bigint,
             'categorias', coalesce(
               jsonb_agg(jsonb_build_object(
                 'categoria', p.category_id,
                 'nome', c.name,
                 'tipo', p.kind,
                 'total_centavos', p.total
               ) ORDER BY p.total DESC, c.name, p.kind, p.category_id),
               '[]'::jsonb))
      FROM por_categoria p
      LEFT JOIN public.finance_categories c ON c.id = p.category_id AND c.shop_id = _shop_id
  );
END;
$$;

COMMENT ON FUNCTION public.brizu_financeiro_do_mes(uuid) IS
  'Brizu: receitas, despesas e total por categoria do mês corrente no fuso da loja, somados no banco a partir de finance_entries. Só a dona (42501). PLANO-BRIZU R63.';

CREATE FUNCTION public.brizu_financeiro_lancamentos(
  _shop_id uuid,
  _antes_do_dia date DEFAULT NULL,
  _antes_de timestamp with time zone DEFAULT NULL,
  _antes_id uuid DEFAULT NULL,
  _limite integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_mes date;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'financeiro: restrito à dona da loja' USING ERRCODE = '42501';
  END IF;
  IF _limite IS NULL OR _limite < 1 OR _limite > 100
     OR num_nulls(_antes_do_dia, _antes_de, _antes_id) NOT IN (0, 3) THEN
    RAISE EXCEPTION 'financeiro: parâmetros da lista inválidos' USING ERRCODE = '22023';
  END IF;
  -- as páginas seguintes ficam no mês da primeira, mesmo que o mês vire com a tela aberta
  SELECT date_trunc('month', coalesce(_antes_do_dia::timestamp, statement_timestamp() AT TIME ZONE s.timezone))::date
    INTO v_mes
    FROM public.shops s WHERE s.id = _shop_id;

  RETURN (
    WITH pagina AS (
      -- uma linha a mais do que a página: diz se há próxima
      SELECT f.id, f.kind, f.amount_cents, f.description, f.entry_date, f.created_at, f.category_id,
             row_number() OVER (ORDER BY f.entry_date DESC, f.created_at DESC, f.id DESC) AS n
        FROM public.finance_entries f
       WHERE f.shop_id = _shop_id
         AND f.entry_date >= v_mes
         AND f.entry_date < (v_mes + interval '1 month')::date
         AND (_antes_id IS NULL
              OR (f.entry_date, f.created_at, f.id) < (_antes_do_dia, _antes_de, _antes_id))
       ORDER BY f.entry_date DESC, f.created_at DESC, f.id DESC
       LIMIT _limite + 1
    )
    SELECT jsonb_build_object(
             'itens', coalesce(
               jsonb_agg(jsonb_build_object(
                 'id', p.id,
                 'tipo', p.kind,
                 'centavos', p.amount_cents,
                 'descricao', p.description,
                 'categoria', c.name,
                 'dia', p.entry_date
               ) ORDER BY p.n) FILTER (WHERE p.n <= _limite),
               '[]'::jsonb),
             'proximo', CASE WHEN count(*) > _limite THEN
               (SELECT jsonb_build_object('antes_do_dia', u.entry_date, 'antes_de', u.created_at, 'antes_id', u.id)
                  FROM pagina u WHERE u.n = _limite)
             END)
      FROM pagina p
      LEFT JOIN public.finance_categories c ON c.id = p.category_id AND c.shop_id = _shop_id
  );
END;
$$;

COMMENT ON FUNCTION public.brizu_financeiro_lancamentos(uuid, date, timestamp with time zone, uuid, integer) IS
  'Brizu: uma página de lançamentos do mês corrente no fuso da loja, ou do mês do cursor (até 100, do mais novo para o mais antigo) e o cursor da próxima. Só a dona (42501); parâmetro inválido 22023. PLANO-BRIZU R63.';

REVOKE ALL ON FUNCTION public.brizu_financeiro_do_mes(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.brizu_financeiro_lancamentos(uuid, date, timestamp with time zone, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_financeiro_do_mes(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_financeiro_lancamentos(uuid, date, timestamp with time zone, uuid, integer) TO authenticated, service_role;

-- ── a mesma régua da dona no que já existia ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.brizu_financeiro_recebimentos_kpis(_shop_id uuid, _hoje timestamp with time zone, _semana timestamp with time zone, _mes timestamp with time zone, _ate timestamp with time zone)
 RETURNS TABLE(hoje_cents bigint, semana_cents bigint, mes_cents bigint, fechada_sem_data uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'financeiro: restrito ao dono da loja' USING ERRCODE = '42501';
  END IF;
  -- semana (7 dias) e mês (até 31 dias) terminam em _ate: 45 dias cobrem os dois
  IF _hoje IS NULL OR _semana IS NULL OR _mes IS NULL OR _ate IS NULL
     OR _hoje >= _ate OR _semana >= _ate OR _mes >= _ate
     OR _ate - least(_hoje, _semana, _mes) > interval '45 days' THEN
    RAISE EXCEPTION 'financeiro: período inválido' USING ERRCODE = '22023';
  END IF;

  -- uma instrução só: as somas e a comanda fechada sem data no mesmo snapshot
  RETURN QUERY
  SELECT coalesce(sum(c.total_cents) FILTER (WHERE c.closed_at >= _hoje), 0)::bigint,
         coalesce(sum(c.total_cents) FILTER (WHERE c.closed_at >= _semana), 0)::bigint,
         coalesce(sum(c.total_cents) FILTER (WHERE c.closed_at >= _mes), 0)::bigint,
         (SELECT s.id
            FROM public.comandas s
           WHERE s.shop_id = _shop_id
             AND s.status = 'closed'
             AND s.closed_at IS NULL
           LIMIT 1)
    FROM public.comandas c
   WHERE c.shop_id = _shop_id
     AND c.status = 'closed'
     AND c.closed_at >= least(_hoje, _semana, _mes)
     AND c.closed_at < _ate
     AND c.closed_at <= statement_timestamp()
     AND public.brizu_dona_da_loja(_shop_id, auth.uid());
END;
$function$;

CREATE OR REPLACE FUNCTION public.brizu_financeiro_pagamentos(_shop_id uuid, _inicio timestamp with time zone, _fim timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_resultado jsonb;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'financeiro: restrito ao dono da loja' USING ERRCODE = '42501';
  END IF;
  IF _inicio IS NULL OR _fim IS NULL OR _fim <= _inicio
     OR _fim - _inicio > interval '367 days' THEN
    RAISE EXCEPTION 'financeiro: período inválido (até 1 ano)' USING ERRCODE = '22023';
  END IF;

  -- uma instrução só: as linhas e a comanda fechada sem data no mesmo snapshot
  SELECT jsonb_build_object(
           'linhas',
           coalesce((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'metodo', g.metodo,
                        'quantidade', g.quantidade,
                        'liquido_cents', g.liquido_cents
                      )
                      ORDER BY g.metodo NULLS LAST
                    )
               FROM (
                 -- a comanda com sinal entra em duas linhas: o que veio online e o que veio no balcão
                 SELECT parte.metodo,
                        count(*)::bigint AS quantidade,
                        sum(parte.valor)::bigint AS liquido_cents
                   FROM public.comandas c
                  CROSS JOIN LATERAL (
                    SELECT c.payment_method AS metodo, c.total_cents - c.pago_online_cents AS valor
                     WHERE c.payment_method IS DISTINCT FROM 'online'
                    UNION ALL
                    SELECT 'online', c.pago_online_cents WHERE c.pago_online_cents > 0
                  ) AS parte
                  WHERE c.shop_id = _shop_id
                    AND c.status = 'closed'
                    AND c.closed_at >= _inicio
                    AND c.closed_at < _fim
                    AND c.closed_at <= statement_timestamp()
                    AND public.brizu_dona_da_loja(_shop_id, auth.uid())
                  GROUP BY parte.metodo
               ) g
           ), '[]'::jsonb),
           -- quantas comandas: não é a soma das linhas, a paga em duas partes aparece em duas
           'comandas',
           (SELECT count(*)
              FROM public.comandas n
             WHERE n.shop_id = _shop_id
               AND n.status = 'closed'
               AND n.closed_at >= _inicio
               AND n.closed_at < _fim
               AND n.closed_at <= statement_timestamp()
               AND public.brizu_dona_da_loja(_shop_id, auth.uid())),
           'fechada_sem_data',
           (SELECT s.id
              FROM public.comandas s
             WHERE s.shop_id = _shop_id
               AND s.status = 'closed'
               AND s.closed_at IS NULL
               AND public.brizu_dona_da_loja(_shop_id, auth.uid())
             LIMIT 1)
         )
    INTO v_resultado;

  RETURN v_resultado;
END;
$function$;

CREATE OR REPLACE FUNCTION public.brizu_financeiro_recebimentos_lista(_shop_id uuid, _desde timestamp with time zone, _cursor_aberta timestamp with time zone, _cursor_id uuid, _limite integer)
 RETURNS TABLE(id uuid, status text, total_cents integer, payment_method text, opened_at timestamp with time zone, closed_at timestamp with time zone, cliente text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'financeiro: restrito ao dono da loja' USING ERRCODE = '42501';
  END IF;
  IF _desde IS NULL OR _limite IS NULL OR _limite < 1 OR _limite > 1000
     OR (_cursor_aberta IS NULL) <> (_cursor_id IS NULL) THEN
    RAISE EXCEPTION 'financeiro: parâmetros da lista inválidos' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT c.id, c.status, c.total_cents, c.payment_method, c.opened_at, c.closed_at, cl.name
    FROM public.comandas c
    LEFT JOIN public.clients cl ON cl.id = c.client_id AND cl.shop_id = c.shop_id
   WHERE c.shop_id = _shop_id
     AND c.opened_at >= _desde
     AND (_cursor_aberta IS NULL OR (c.opened_at, c.id) < (_cursor_aberta, _cursor_id))
     AND public.brizu_dona_da_loja(_shop_id, auth.uid())
   ORDER BY c.opened_at DESC, c.id DESC
   LIMIT _limite;
END;
$function$;

CREATE OR REPLACE FUNCTION public.brizu_sofia_receita_atendimentos(_shop_id uuid, _desde timestamp with time zone)
 RETURNS TABLE(concluidos bigint, receita numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'financeiro: restrito ao dono da loja' USING ERRCODE = '42501';
  END IF;
  IF _desde IS NULL OR _desde < statement_timestamp() - interval '181 days' THEN
    RAISE EXCEPTION 'financeiro: período inválido (até 180 dias)' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT count(*)::bigint, coalesce(sum(a.price), 0)::numeric
    FROM public.appointments a
   WHERE a.shop_id = _shop_id
     AND a.status = 'completed'
     AND a.starts_at >= _desde
     AND public.brizu_dona_da_loja(_shop_id, auth.uid());
END;
$function$;

-- ── percentual de comissão entre 0 e 100 (NaN é maior que qualquer número: não passa) ─────────────
ALTER TABLE public.professionals
  ADD CONSTRAINT professionals_commission_pct_0_a_100 CHECK (commission_pct BETWEEN 0 AND 100) NOT VALID;
ALTER TABLE public.services
  ADD CONSTRAINT services_commission_pct_0_a_100 CHECK (commission_pct BETWEEN 0 AND 100) NOT VALID;

COMMIT;
