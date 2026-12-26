-- PLANO-BRIZU 2.3k: os números do financeiro (Pagamentos e os indicadores de
-- Recebimentos) passam a vir de RPCs que só a DONA da loja executa, somados no
-- banco numa instrução só.
--
-- Antes:
--  - Pagamentos (/admin/financeiro/cartoes) lia as comandas DIRETO do navegador
--    e somava em JavaScript. A RLS de comandas deixa qualquer membro da loja
--    ler (a recepção precisa delas na tela de comandas), então nada no banco
--    garantia que só a dona visse o financeiro (OWNER_ONLY_PATHS só esconde a
--    rota na interface);
--  - os indicadores de Recebimentos eram lidos em até 61 páginas pelo servidor
--    e somados no Node, sem snapshot: uma comanda gravada com closed_at anterior
--    ao cursor durante a leitura ficava de fora sem aviso, e a checagem de
--    "comanda fechada sem data" era outra consulta.
--
-- Agora:
-- 1. public.brizu_financeiro_pagamentos(_shop_id, _inicio, _fim): comandas
--    fechadas em [_inicio, _fim), agrupadas pelo método gravado, com a
--    quantidade e o valor recebido: soma de total_cents, que JÁ é o líquido
--    (dz23_close_comanda grava total_cents = subtotal - desconto). A tela antiga
--    subtraía discount_cents de novo e mostrava menos que o recebido; agora
--    Pagamentos e os indicadores somam o mesmo valor. Período de no máximo 367 dias (um ano
--    civil inteiro no relógio da loja cabe).
-- 2. public.brizu_financeiro_recebimentos_kpis(_shop_id, _hoje, _semana, _mes,
--    _ate): soma de total_cents das comandas fechadas desde cada início até
--    _ate (00:00 de amanhã na loja: comanda com data no futuro não entra), e o
--    id de UMA comanda fechada sem closed_at (ou nulo). Tudo na MESMA instrução,
--    logo no mesmo snapshot: se houver comanda fechada sem data, o servidor
--    mostra "Indisponível" em vez de um total que não a inclui. Os inícios vêm
--    do servidor, no relógio da loja (src/lib/shop-clock.ts).
--
-- As duas: SECURITY DEFINER com search_path fixo; a dona é conferida por
-- public.is_shop_primary_owner(_shop_id, auth.uid()) ANTES de ler qualquer
-- linha; quem não é dona (recepção, profissional, outra loja, sem sessão)
-- recebe 42501 (insufficient_privilege), e período inválido recebe 22023
-- (invalid_parameter_value). EXECUTE só para authenticated e service_role.
-- Comanda com closed_at depois do instante da consulta (statement_timestamp)
-- nunca entra, mesmo que o chamador mande um período no futuro: o teto vem do
-- servidor, não da tela.
-- A dona é conferida duas vezes no MESMO snapshot (função STABLE: todos os
-- comandos veem o snapshot da chamada): no IF (42501) e de novo dentro da
-- própria instrução da soma (EXISTS em shops.owner_id = auth.uid()), para que
-- autorização e leitura nunca dependam de comandos separados.
-- Leitura pura: STABLE, sem tabela nova, sem lock, sem mudança de dado.
-- O CHECK (status <> 'closed' OR closed_at IS NOT NULL) NÃO entra aqui: o
-- ADD CONSTRAINT trava a tabela do caixa e pode exigir limpeza de dados de
-- produção; o pré-voo (docs/deploy/pre-voo-migracoes.sql) lista as lojas com
-- comanda fechada sem data.
BEGIN;

CREATE OR REPLACE FUNCTION public.brizu_financeiro_pagamentos(
  _shop_id uuid,
  _inicio timestamp with time zone,
  _fim timestamp with time zone
)
RETURNS TABLE(metodo text, quantidade bigint, liquido_cents bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_primary_owner(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'financeiro: restrito ao dono da loja' USING ERRCODE = '42501';
  END IF;
  IF _inicio IS NULL OR _fim IS NULL OR _fim <= _inicio
     OR _fim - _inicio > interval '367 days' THEN
    RAISE EXCEPTION 'financeiro: período inválido (até 1 ano)' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT c.payment_method,
         count(*)::bigint,
         sum(c.total_cents)::bigint
    FROM public.comandas c
   WHERE c.shop_id = _shop_id
     AND c.status = 'closed'
     AND c.closed_at >= _inicio
     AND c.closed_at < _fim
     AND c.closed_at <= statement_timestamp()
     AND EXISTS (SELECT 1 FROM public.shops o WHERE o.id = _shop_id AND o.owner_id = auth.uid())
   GROUP BY c.payment_method;
END;
$$;

COMMENT ON FUNCTION public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone) IS
  'Brizu: Pagamentos por método (comandas fechadas em [_inicio, _fim), soma de total_cents, que já é o líquido). Só a dona (42501); período até 367 dias (22023). PLANO-BRIZU 2.3k.';

REVOKE ALL ON FUNCTION public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_financeiro_recebimentos_kpis(
  _shop_id uuid,
  _hoje timestamp with time zone,
  _semana timestamp with time zone,
  _mes timestamp with time zone,
  _ate timestamp with time zone
)
RETURNS TABLE(hoje_cents bigint, semana_cents bigint, mes_cents bigint, fechada_sem_data uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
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
$$;

COMMENT ON FUNCTION public.brizu_financeiro_recebimentos_kpis(uuid, timestamp with time zone, timestamp with time zone, timestamp with time zone, timestamp with time zone) IS
  'Brizu: indicadores de Recebimentos (soma de total_cents das comandas fechadas desde hoje, semana e mês até _ate) e uma comanda fechada sem data, na mesma instrução. Só a dona (42501). PLANO-BRIZU 2.3k.';

REVOKE ALL ON FUNCTION public.brizu_financeiro_recebimentos_kpis(uuid, timestamp with time zone, timestamp with time zone, timestamp with time zone, timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_financeiro_recebimentos_kpis(uuid, timestamp with time zone, timestamp with time zone, timestamp with time zone, timestamp with time zone) TO authenticated, service_role;

COMMIT;
