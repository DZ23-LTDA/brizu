-- "Formas de pagamento" com pacote e clube, e o devolvido do período (item 1.259).
-- Antes: o quadro e a Sofia só liam comandas. A venda de pacote e a mensalidade do clube entravam no livro e no caixa, e não apareciam.
-- 1. As linhas somam também a receita de pacote e de clube, pela forma gravada em cada uma (private.brizu_formas_da_receita). Pacote
--    pago em duas formas aparece em duas linhas e conta um pacote.
-- 2. A resposta ganha pacotes, pacotes_cents, clube, clube_cents e devolvido_cents. "comandas" não muda: o ticket médio da Sofia
--    continua só das comandas.
-- 3. devolvido_cents sai do livro, pelo dia do lançamento, como em brizu_financeiro_do_mes: os dois números batem.
-- O instante é o do registro da venda: comanda fechada, pacote vendido ou mensalidade recebida.
-- Depois da 20261124003494 (formas do pacote) e da 20261124003486 (clube). A 20261124003560 mexe no mesmo trecho e entra depois.
-- Rollback: docs/deploy/rollback/20261124003520-desfaz-quadro-com-pacote-e-clube.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- plpgsql só descobre a coluna na primeira chamada: sem o clube, para aqui
DO $antes$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.finance_entries'::regclass AND attname = 'clube_periodo_id' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'aplique antes a 20261124003486 (clube)';
  END IF;
END;
$antes$;

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para
CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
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

-- o parêntese abre e fecha na mesma troca: em duas, a função do meio não compilaria
SELECT pg_temp.trocar('public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone)',
$de$                 SELECT parte.metodo,
                        count(*)::bigint AS quantidade,
                        sum(parte.valor)::bigint AS liquido_cents
                   FROM public.comandas c
                  CROSS JOIN LATERAL (
                    SELECT c.payment_method AS metodo, c.total_cents - c.pago_online_cents AS valor
                     WHERE c.payment_method IS DISTINCT FROM 'online' AND c.payment_method IS DISTINCT FROM 'varias'
                    UNION ALL
                    SELECT p.forma, p.valor_cents FROM private.brizu_formas_da_comanda AS p
                     WHERE p.comanda_id = c.id AND c.payment_method = 'varias'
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
$de$,
$para$                 SELECT tudo.metodo, sum(tudo.quantidade)::bigint AS quantidade, sum(tudo.liquido_cents)::bigint AS liquido_cents FROM (
                 SELECT parte.metodo,
                        count(*)::bigint AS quantidade,
                        sum(parte.valor)::bigint AS liquido_cents
                   FROM public.comandas c
                  CROSS JOIN LATERAL (
                    SELECT c.payment_method AS metodo, c.total_cents - c.pago_online_cents AS valor
                     WHERE c.payment_method IS DISTINCT FROM 'online' AND c.payment_method IS DISTINCT FROM 'varias'
                    UNION ALL
                    SELECT p.forma, p.valor_cents FROM private.brizu_formas_da_comanda AS p
                     WHERE p.comanda_id = c.id AND c.payment_method = 'varias'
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
                 UNION ALL
                 -- o pacote vendido e a mensalidade do clube não têm comanda: a forma está na receita deles
                 SELECT forma.key, count(*)::bigint, sum(forma.value::bigint)::bigint
                   FROM public.finance_entries v
                  CROSS JOIN LATERAL jsonb_each_text(private.brizu_formas_da_receita(v.id)) AS forma
                  WHERE v.shop_id = _shop_id
                    AND v.kind = 'income'
                    AND num_nonnulls(v.client_package_id, v.clube_periodo_id) > 0
                    AND v.created_at >= _inicio
                    AND v.created_at < _fim
                    AND public.brizu_dona_da_loja(_shop_id, auth.uid())
                  GROUP BY forma.key
                 ) AS tudo GROUP BY tudo.metodo
$para$);
SELECT pg_temp.trocar('public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone)',
$de$    INTO v_resultado;$de$,
$para$    INTO v_resultado
    FROM (SELECT count(*) FILTER (WHERE v.client_package_id IS NOT NULL) AS pacotes,
                 coalesce(sum(v.amount_cents) FILTER (WHERE v.client_package_id IS NOT NULL), 0)::bigint AS pacotes_cents,
                 count(*) FILTER (WHERE v.clube_periodo_id IS NOT NULL) AS clube,
                 coalesce(sum(v.amount_cents) FILTER (WHERE v.clube_periodo_id IS NOT NULL), 0)::bigint AS clube_cents
            FROM public.finance_entries v
           WHERE v.shop_id = _shop_id
             AND v.kind = 'income'
             AND num_nonnulls(v.client_package_id, v.clube_periodo_id) > 0
             AND v.created_at >= _inicio
             AND v.created_at < _fim
             AND public.brizu_dona_da_loja(_shop_id, auth.uid())) AS vendas;$para$);
SELECT pg_temp.trocar('public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone)',
$de$           'fechada_sem_data',
$de$,
$para$           'pacotes', vendas.pacotes, 'pacotes_cents', vendas.pacotes_cents,
           'clube', vendas.clube, 'clube_cents', vendas.clube_cents,
           -- pelo dia do lançamento no relógio da loja, como brizu_financeiro_do_mes
           'devolvido_cents',
           (SELECT coalesce(sum(d.amount_cents), 0)::bigint
              FROM public.finance_entries d
             WHERE d.shop_id = _shop_id
               AND d.devolve_receita_id IS NOT NULL
               AND d.entry_date BETWEEN private.brizu_dia_da_loja(_shop_id, _inicio)
                                    AND private.brizu_dia_da_loja(_shop_id, _fim - interval '1 microsecond')
               AND public.brizu_dona_da_loja(_shop_id, auth.uid())),
           'fechada_sem_data',
$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
