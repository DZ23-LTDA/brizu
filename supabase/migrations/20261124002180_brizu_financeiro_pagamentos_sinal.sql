-- PLANO-BRIZU R25 (item 1): Pagamentos passa a dizer quando existe comanda
-- FECHADA sem closed_at na loja, em vez de mostrar um total menor sem aviso.
--
-- Antes (20261124002160): public.brizu_financeiro_pagamentos devolvia só as
-- linhas por método (TABLE metodo, quantidade, liquido_cents) das comandas com
-- closed_at no período. Uma comanda com status 'closed' e closed_at nulo (dado
-- antigo ou corrigido à mão; os fechamentos de hoje gravam closed_at pelo banco)
-- ficava fora da soma, e a tela não tinha como saber. Os indicadores de
-- Recebimentos já mostravam "Indisponível" nesse caso; Pagamentos não.
--
-- Agora a função devolve jsonb, numa instrução só (mesmo snapshot):
--   { "linhas": [ { "metodo", "quantidade", "liquido_cents" }, ... ],
--     "fechada_sem_data": <uuid de UMA comanda fechada sem data> | null }
-- O jsonb permite mandar o sinal também quando o período não tem nenhuma
-- comanda (com RETURNS TABLE não haveria linha para carregar o sinal).
-- O tipo de retorno muda, então é DROP + CREATE (CREATE OR REPLACE não troca o
-- tipo). Regras mantidas da 2160: dona conferida no IF (42501 "restrito ao
-- dono") e de novo dentro da instrução (shops.owner_id = auth.uid()), período
-- de até 367 dias (22023), closed_at <= statement_timestamp(), soma de
-- total_cents (já líquido do desconto), EXECUTE só para authenticated e
-- service_role. A tela e src/integrations/supabase/types.ts leem o formato novo
-- no mesmo commit.
BEGIN;

DROP FUNCTION IF EXISTS public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone);

CREATE FUNCTION public.brizu_financeiro_pagamentos(
  _shop_id uuid,
  _inicio timestamp with time zone,
  _fim timestamp with time zone
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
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
                 SELECT c.payment_method AS metodo,
                        count(*)::bigint AS quantidade,
                        sum(c.total_cents)::bigint AS liquido_cents
                   FROM public.comandas c
                  WHERE c.shop_id = _shop_id
                    AND c.status = 'closed'
                    AND c.closed_at >= _inicio
                    AND c.closed_at < _fim
                    AND c.closed_at <= statement_timestamp()
                    AND EXISTS (SELECT 1 FROM public.shops o WHERE o.id = _shop_id AND o.owner_id = auth.uid())
                  GROUP BY c.payment_method
               ) g
           ), '[]'::jsonb),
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
$$;

COMMENT ON FUNCTION public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone) IS
  'Brizu: Pagamentos por método em jsonb {linhas: [{metodo, quantidade, liquido_cents}], fechada_sem_data} (comandas fechadas em [_inicio, _fim), soma de total_cents, que já é o líquido). Só a dona (42501); período até 367 dias (22023). PLANO-BRIZU 2.3k e R25.';

REVOKE ALL ON FUNCTION public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone) TO authenticated, service_role;

COMMIT;
