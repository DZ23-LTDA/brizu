-- Rollback da 20261124003153 (o mês do Financeiro somado no banco). Volte o app ANTES:
-- /admin/financeiro chama as duas rotinas e, sem elas, mostra "Não foi possível carregar". Recebimentos,
-- Pagamentos e a receita pela Sofia voltam a ser só da dona principal. Nenhum dado muda.
-- Depois, REGERE a ACL do corte a partir do banco (gerar-reconciliar-acl-funcoes.sql) ou volte o
-- commit: o reconciliar-acl-funcoes.sql deste commit cita as rotinas e falha sem elas.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_financeiro_do_mes(uuid);
DROP FUNCTION IF EXISTS public.brizu_financeiro_lancamentos(uuid, date, timestamp with time zone, uuid, integer);

ALTER TABLE public.professionals DROP CONSTRAINT IF EXISTS professionals_commission_pct_0_a_100;
ALTER TABLE public.services DROP CONSTRAINT IF EXISTS services_commission_pct_0_a_100;

CREATE OR REPLACE FUNCTION public.brizu_financeiro_recebimentos_kpis(_shop_id uuid, _hoje timestamp with time zone, _semana timestamp with time zone, _mes timestamp with time zone, _ate timestamp with time zone)
 RETURNS TABLE(hoje_cents bigint, semana_cents bigint, mes_cents bigint, fechada_sem_data uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_primary_owner(_shop_id, auth.uid()) IS NOT TRUE THEN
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
     AND EXISTS (SELECT 1 FROM public.shops o WHERE o.id = _shop_id AND o.owner_id = auth.uid());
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
  IF auth.uid() IS NULL OR public.is_shop_primary_owner(_shop_id, auth.uid()) IS NOT TRUE THEN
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
                    AND EXISTS (SELECT 1 FROM public.shops o WHERE o.id = _shop_id AND o.owner_id = auth.uid())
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
               AND EXISTS (SELECT 1 FROM public.shops o WHERE o.id = _shop_id AND o.owner_id = auth.uid())),
           'fechada_sem_data',
           (SELECT s.id
              FROM public.comandas s
             WHERE s.shop_id = _shop_id
               AND s.status = 'closed'
               AND s.closed_at IS NULL
               AND EXISTS (SELECT 1 FROM public.shops o WHERE o.id = _shop_id AND o.owner_id = auth.uid())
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
  IF auth.uid() IS NULL OR public.is_shop_primary_owner(_shop_id, auth.uid()) IS NOT TRUE THEN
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
     AND EXISTS (SELECT 1 FROM public.shops o WHERE o.id = _shop_id AND o.owner_id = auth.uid())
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
  IF auth.uid() IS NULL OR public.is_shop_primary_owner(_shop_id, auth.uid()) IS NOT TRUE THEN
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
     AND EXISTS (SELECT 1 FROM public.shops o WHERE o.id = _shop_id AND o.owner_id = auth.uid());
END;
$function$;

COMMIT;
