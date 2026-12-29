-- PLANO-BRIZU R63: os números da plataforma somados no banco. Só leitura.
--
-- Antes: o servidor lia linhas soltas e somava. A API corta cada resposta em 1.000 linhas, então a lista de
-- estabelecimentos mostrava zero cliente e zero receita em quem tem movimento, e o painel contava no máximo 1.000.
--
-- Agora:
--   * brizu_plataforma_numeros_das_lojas(_lojas): uma linha por estabelecimento pedido (até 500);
--   * brizu_plataforma_resumo(): as contagens da plataforma inteira.
-- Receita e vendas vêm em duas partes, receitas e devoluções; quem chama subtrai. A devolução pesa no dia em que
-- saiu, então as vendas de 30 dias podem ser negativas. Os dias são os de Brasília, que a tela diz.
-- O PREÇO não está aqui: o resumo diz quantos estabelecimentos ativos há por plano, ciclo, origem, vencimento e
-- price_id, e o servidor multiplica pelo catálogo vendido (src/data/stripe-catalog.ts).
-- Só o servidor (service_role) executa, depois de conferir super_admin com o segundo fator.
-- Desfazer: docs/deploy/rollback/20261124003592-desfaz-numeros-da-plataforma.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.brizu_plataforma_numeros_das_lojas(_lojas uuid[])
RETURNS TABLE (
  shop_id uuid,
  dona_email text,
  dona_ultimo_login timestamptz,
  profissionais bigint,
  clientes bigint,
  atendimentos bigint,
  receitas_centavos bigint,
  devolucoes_centavos bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF cardinality(_lojas) > 500 THEN
    RAISE EXCEPTION 'plataforma: até 500 estabelecimentos por pedido' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT s.id, u.email::text, u.last_sign_in_at,
         (SELECT count(*) FROM public.professionals p WHERE p.shop_id = s.id AND p.active),
         (SELECT count(*) FROM public.clients c WHERE c.shop_id = s.id),
         (SELECT count(*) FROM public.appointments a WHERE a.shop_id = s.id),
         l.receitas, l.devolucoes
    FROM public.shops s
    LEFT JOIN auth.users u ON u.id = s.owner_id
    CROSS JOIN LATERAL (
      SELECT coalesce(sum(f.amount_cents) FILTER (WHERE f.kind = 'income'), 0)::bigint AS receitas,
             coalesce(sum(f.amount_cents) FILTER (WHERE f.devolve_receita_id IS NOT NULL), 0)::bigint AS devolucoes
        FROM public.finance_entries f
       WHERE f.shop_id = s.id
    ) l
   WHERE s.id = ANY (_lojas);
END
$$;
COMMENT ON FUNCTION public.brizu_plataforma_numeros_das_lojas(uuid[]) IS
  'Números de até 500 estabelecimentos para a tela Empresas da plataforma: dona, equipe ativa, clientes, atendimentos, receitas e devoluções de sempre. Só o servidor executa (R63, 20261124003592).';

CREATE OR REPLACE FUNCTION public.brizu_plataforma_resumo()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  -- "ativa" é quem tem o plano pago valendo pela regra do plano (carência e concessão contam; teste, suspensa e sem
  -- acesso, não). A situação gravada sozinha deixaria de fora o atrasado que ainda está no período pago.
  WITH regra AS MATERIALIZED (
    SELECT s.id, coalesce(p.access IN ('FULL', 'GRACE'), false) AS vale,
           -- o acesso pode vir de uma concessão da plataforma com a cobrança parada: é ativa, mas não é receita
           coalesce(s.plan_status, 'active') IN ('canceled', 'cancelled', 'unpaid', 'incomplete', 'paused', 'trialing')
             AS sem_cobranca
      FROM public.shops s
      LEFT JOIN LATERAL private.brizu_plano_acesso(s.id) p ON true
  )
  SELECT jsonb_build_object(
    'lojas', (
      SELECT jsonb_build_object(
               'total', count(*),
               'ativas', count(*) FILTER (WHERE r.vale),
               'em_teste', count(*) FILTER (WHERE s.plan_status = 'trialing'),
               'atrasadas', count(*) FILTER (WHERE s.plan_status = 'past_due'),
               'canceladas', count(*) FILTER (WHERE s.plan_status = 'canceled'),
               'suspensas', count(*) FILTER (WHERE s.suspensa_em IS NOT NULL),
               'novas_30d', count(*) FILTER (WHERE s.created_at >= now() - interval '30 days'),
               'novas_30d_anteriores', count(*) FILTER (WHERE s.created_at < now() - interval '30 days'
                                                          AND s.created_at >= now() - interval '60 days'),
               -- pré-cadastro que ninguém assumiu ganha a data de teste por padrão, mas nunca testou
               'testes_terminados', count(*) FILTER (WHERE s.trial_ends_at < now() AND s.claim_status = 'claimed'),
               'testes_que_ficaram', count(*) FILTER (WHERE s.trial_ends_at < now() AND s.claim_status = 'claimed'
                                                        AND r.vale),
               -- aproximado: updated_at muda por qualquer edição; a data real do cancelamento não é guardada
               'canceladas_30d_aprox', count(*) FILTER (WHERE s.plan_status = 'canceled'
                                                          AND s.updated_at >= now() - interval '30 days'))
        FROM public.shops s JOIN regra r ON r.id = s.id),
    -- 30 dias no horário de Brasília, hoje incluído
    'movimento_30d', (
      SELECT jsonb_build_object(
               'receitas_centavos', coalesce(sum(f.amount_cents) FILTER (WHERE f.kind = 'income'), 0)::bigint,
               'devolucoes_centavos', coalesce(sum(f.amount_cents) FILTER (WHERE f.devolve_receita_id IS NOT NULL), 0)::bigint)
        FROM (SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date AS dia) hoje
        JOIN public.finance_entries f ON f.entry_date > hoje.dia - 30 AND f.entry_date <= hoje.dia),
    'ativas', (
      SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY g.plano, g.ciclo, g.origem, g.preco, g.vencida), '[]'::jsonb)
        FROM (
          SELECT s.plan AS plano, s.plan_cycle AS ciclo, s.plan_origem AS origem, a.price_id AS preco,
                 coalesce(s.plan_expires_at <= now(), false) AS vencida, r.sem_cobranca, count(*) AS quantidade
            FROM public.shops s
            JOIN regra r ON r.id = s.id AND r.vale
            -- o preço que a assinatura do cartão usa: a de verdade antes da de teste, a em vigor antes das outras
            LEFT JOIN LATERAL (
              SELECT ss.price_id
                FROM public.stripe_subscriptions ss
               WHERE ss.shop_id = s.id AND s.plan_origem = 'stripe'
               ORDER BY (ss.environment = 'live') DESC, (ss.status IN ('active', 'trialing')) DESC,
                        ss.updated_at DESC NULLS LAST, ss.id
               LIMIT 1
            ) a ON true
           GROUP BY s.plan, s.plan_cycle, s.plan_origem, a.price_id, coalesce(s.plan_expires_at <= now(), false), r.sem_cobranca
        ) g))
$$;
COMMENT ON FUNCTION public.brizu_plataforma_resumo() IS
  'Contagens da plataforma inteira: estabelecimentos por situação, novas, testes, cancelamentos (aproximado), movimento de 30 dias e lojas ativas por plano, ciclo, origem e price_id. Sem preço: o servidor usa o catálogo. Só o servidor executa (R63, 20261124003592).';

ALTER FUNCTION public.brizu_plataforma_numeros_das_lojas(uuid[]) OWNER TO postgres;
ALTER FUNCTION public.brizu_plataforma_resumo() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_plataforma_numeros_das_lojas(uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_plataforma_resumo() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_plataforma_numeros_das_lojas(uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_plataforma_resumo() TO service_role;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.brizu_plataforma_numeros_das_lojas(uuid[])', 'public.brizu_plataforma_resumo()'] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE')
       OR NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'permissões erradas em %', f;
    END IF;
  END LOOP;
END $$;

COMMIT;
