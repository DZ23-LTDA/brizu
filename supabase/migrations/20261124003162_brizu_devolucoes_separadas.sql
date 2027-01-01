-- PLANO-BRIZU R63: "Devoluções" separada no Financeiro e em Relatórios. Só leitura do livro; depende da
-- 20261124003156, que marca a devolução em finance_entries.devolve_receita_id.
--
-- Antes: a devolução ao cliente entrava em "Despesas", misturada com aluguel e produto. O resultado já
-- saía certo, mas a dona não via quanto devolveu.
--
-- Agora as duas rotinas dizem a mais devolucoes_centavos: no mês, em cada categoria e no livro do relatório.
-- despesas_centavos NÃO muda: segue sendo a despesa total, com a devolução dentro, e o campo novo é a parte
-- dela que é devolução. O banco sobe antes do app: se a devolução saísse do total, a tela antiga mostraria um
-- resultado maior que o certo até o app novo entrar.
-- A devolução é reconhecida pela coluna, nunca pelo nome da categoria: a dona também pode lançar à mão uma
-- despesa em "Devoluções", e ela continua despesa.
-- Mesma assinatura, mesma régua (dona e sócia, 42501 para os outros) e mesmos GRANT.
-- Desfazer: docs/deploy/rollback/20261124003162-desfaz-devolucoes-separadas.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.brizu_financeiro_do_mes(_shop_id uuid)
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
      SELECT f.category_id, f.kind, sum(f.amount_cents)::bigint AS total,
             coalesce(sum(f.amount_cents) FILTER (WHERE f.devolve_receita_id IS NOT NULL), 0)::bigint AS devolvido
        FROM public.finance_entries f
       WHERE f.shop_id = _shop_id
         AND f.entry_date >= v_mes
         AND f.entry_date < (v_mes + interval '1 month')::date
       GROUP BY f.category_id, f.kind
    )
    SELECT jsonb_build_object(
             'receitas_centavos', coalesce(sum(p.total) FILTER (WHERE p.kind = 'income'), 0)::bigint,
             'despesas_centavos', coalesce(sum(p.total) FILTER (WHERE p.kind = 'expense'), 0)::bigint,
             'devolucoes_centavos', coalesce(sum(p.devolvido), 0)::bigint,
             'categorias', coalesce(
               jsonb_agg(jsonb_build_object(
                 'categoria', p.category_id,
                 'nome', c.name,
                 'tipo', p.kind,
                 'total_centavos', p.total,
                 'devolucoes_centavos', p.devolvido
               ) ORDER BY p.total DESC, c.name, p.kind, p.category_id),
               '[]'::jsonb))
      FROM por_categoria p
      LEFT JOIN public.finance_categories c ON c.id = p.category_id AND c.shop_id = _shop_id
  );
END;
$$;

COMMENT ON FUNCTION public.brizu_financeiro_do_mes(uuid) IS
  'Brizu: receitas, despesas (com as devoluções dentro), devoluções e total por categoria do mês corrente no fuso da loja, somados no banco a partir de finance_entries. Só a dona (42501). PLANO-BRIZU R63.';

CREATE OR REPLACE FUNCTION public.brizu_relatorio_da_loja(_shop_id uuid, _de date, _ate date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_inicio timestamp with time zone;
  v_fim timestamp with time zone; -- o primeiro instante depois do período
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'relatorio: restrito à dona da loja' USING ERRCODE = '42501';
  END IF;
  IF _de IS NULL OR _ate IS NULL OR _de > _ate THEN
    RAISE EXCEPTION 'relatorio: período inválido' USING ERRCODE = '22023';
  END IF;
  SELECT _de::timestamp AT TIME ZONE s.timezone, (_ate + 1)::timestamp AT TIME ZONE s.timezone
    INTO v_inicio, v_fim
    FROM public.shops s WHERE s.id = _shop_id;

  RETURN (
    WITH do_periodo AS MATERIALIZED (
      SELECT a.status, a.service_id, a.professional_id,
             CASE WHEN a.status = 'completed' AND a.price > '-Infinity' AND a.price < 'Infinity'
                  THEN round(a.price * 100)::bigint ELSE 0 END AS centavos
        FROM public.appointments a
       WHERE a.shop_id = _shop_id
         AND a.starts_at >= v_inicio
         AND a.starts_at < v_fim
    ), servicos AS (
      SELECT s.name AS nome, count(*) AS quantidade, sum(c.centavos)::bigint AS centavos, c.service_id AS id
        FROM do_periodo c
        LEFT JOIN public.services s ON s.id = c.service_id AND s.shop_id = _shop_id
       WHERE c.status = 'completed'
       GROUP BY c.service_id, s.name
       ORDER BY 3 DESC, 2 DESC, 1, 4
       LIMIT 5
    ), profissionais AS (
      SELECT p.name AS nome, count(*) AS quantidade, sum(c.centavos)::bigint AS centavos, c.professional_id AS id
        FROM do_periodo c
        LEFT JOIN public.professionals p ON p.id = c.professional_id AND p.shop_id = _shop_id
       WHERE c.status = 'completed'
         AND c.professional_id IS NOT NULL
       GROUP BY c.professional_id, p.name
       ORDER BY 3 DESC, 2 DESC, 1, 4
       LIMIT 10
    ), por_cliente AS (
      -- o histórico inteiro, não só o período
      SELECT sum(CASE WHEN a.price > '-Infinity' AND a.price < 'Infinity' THEN round(a.price * 100) ELSE 0 END) AS gasto, count(*) AS visitas, max(a.starts_at) AS ultima
        FROM public.appointments a
       WHERE a.shop_id = _shop_id
         AND a.status = 'completed'
         AND a.client_id IS NOT NULL
       GROUP BY a.client_id
    )
    SELECT jsonb_build_object(
      'atendimentos', (
        SELECT jsonb_build_object(
                 'total', count(*),
                 'concluidos', count(*) FILTER (WHERE d.status = 'completed'),
                 'cancelados', count(*) FILTER (WHERE d.status = 'canceled'),
                 'faltas', count(*) FILTER (WHERE d.status = 'no_show'),
                 'concluidos_centavos', coalesce(sum(d.centavos), 0)::bigint)
          FROM do_periodo d),
      'livro', (
        SELECT jsonb_build_object(
                 'receitas_centavos', coalesce(sum(f.amount_cents) FILTER (WHERE f.kind = 'income'), 0)::bigint,
                 'despesas_centavos', coalesce(sum(f.amount_cents) FILTER (WHERE f.kind = 'expense'), 0)::bigint,
                 'devolucoes_centavos', coalesce(sum(f.amount_cents) FILTER (WHERE f.devolve_receita_id IS NOT NULL), 0)::bigint)
          FROM public.finance_entries f
         WHERE f.shop_id = _shop_id
           AND f.entry_date BETWEEN _de AND _ate),
      'servicos', (
        SELECT coalesce(jsonb_agg(jsonb_build_object('nome', s.nome, 'quantidade', s.quantidade, 'centavos', s.centavos)
                 ORDER BY s.centavos DESC, s.quantidade DESC, s.nome, s.id), '[]'::jsonb)
          FROM servicos s),
      'profissionais', (
        SELECT coalesce(jsonb_agg(jsonb_build_object('nome', p.nome, 'quantidade', p.quantidade, 'centavos', p.centavos)
                 ORDER BY p.centavos DESC, p.quantidade DESC, p.nome, p.id), '[]'::jsonb)
          FROM profissionais p),
      'clientes', (
        SELECT jsonb_build_object(
                 'total', count(*),
                 'novos', count(*) FILTER (WHERE c.created_at >= v_inicio AND c.created_at < v_fim))
          FROM public.clients c
         WHERE c.shop_id = _shop_id)
        || (
        SELECT jsonb_build_object(
                 'com_historico', count(*),
                 'voltaram', count(*) FILTER (WHERE h.visitas >= 2),
                 'perdidos', count(*) FILTER (WHERE h.ultima < statement_timestamp() - interval '90 days'),
                 'gasto_medio_centavos', coalesce(round(avg(h.gasto)), 0)::bigint)
          FROM por_cliente h))
  );
END;
$$;

COMMENT ON FUNCTION public.brizu_relatorio_da_loja(uuid, date, date) IS
  'Brizu: as contas de Relatórios (atendimentos, livro com a parte que é devolução, rankings e clientes) feitas no banco, em dias inteiros no fuso da loja. Só a dona (42501); período nulo ou invertido 22023. PLANO-BRIZU R63.';

COMMIT;
