-- PLANO-BRIZU R24 (partes B e C): o que sobrou de faturamento lido pela RLS
-- depois de uma checagem separada passa a ser lido por RPCs só da dona, com a
-- checagem e a leitura na MESMA instrução.
--
-- B. Lista de Recebimentos. Antes: listCustomerReceipts
-- (src/lib/receivables.functions.ts) conferia a dona numa chamada
-- (is_shop_primary_owner) e depois lia public.comandas pela RLS em outra; entre
-- as duas, uma ex-dona que continuasse membro podia ler a lista (achado do
-- Codex no 2.3k). Agora public.brizu_financeiro_recebimentos_lista devolve UMA
-- página de comandas da loja abertas desde _desde, em ordem (opened_at, id)
-- DECRESCENTE, depois do cursor (_cursor_aberta, _cursor_id), com o nome do
-- cliente (só cliente da MESMA loja). A busca sem acento e a paginação por
-- cursor continuam no servidor, chamando esta RPC a cada página (cada página
-- reconfere a dona).
--
-- C. Sofia. Decisão do orquestrador (delegada pela dona, 2026-12-09): o
-- gerente não vê faturamento. query_payments passa a ler
-- public.brizu_financeiro_pagamentos (2160/2180, já só da dona; nada muda
-- nela aqui). query_financial passa a ler
-- public.brizu_sofia_receita_atendimentos (nova): atendimentos concluídos e a
-- soma de appointments.price desde _desde (até 180 dias, o limite da
-- ferramenta), só da dona.
--
-- As duas funções novas: plpgsql STABLE SECURITY DEFINER, search_path
-- pg_catalog; a dona conferida no IF (42501 "restrito ao dono") e de novo
-- dentro da própria instrução (shops.owner_id = auth.uid()), como as RPCs da
-- 2160 (loja nula cai no 42501). Parâmetros inválidos dão 22023. Leitura pura:
-- sem tabela nova, sem lock, sem gravar nada. EXECUTE só para authenticated e
-- service_role.
BEGIN;

CREATE OR REPLACE FUNCTION public.brizu_financeiro_recebimentos_lista(
  _shop_id uuid,
  _desde timestamp with time zone,
  _cursor_aberta timestamp with time zone,
  _cursor_id uuid,
  _limite integer
)
RETURNS TABLE(
  id uuid,
  status text,
  total_cents integer,
  payment_method text,
  opened_at timestamp with time zone,
  closed_at timestamp with time zone,
  cliente text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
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
$$;

COMMENT ON FUNCTION public.brizu_financeiro_recebimentos_lista(uuid, timestamp with time zone, timestamp with time zone, uuid, integer) IS
  'Brizu: lista de Recebimentos (comandas abertas desde _desde, ordem opened_at/id decrescente depois do cursor, com o nome do cliente da mesma loja), uma página de até 1000. Só a dona (42501); parâmetros inválidos 22023. PLANO-BRIZU R24 B.';

REVOKE ALL ON FUNCTION public.brizu_financeiro_recebimentos_lista(uuid, timestamp with time zone, timestamp with time zone, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_financeiro_recebimentos_lista(uuid, timestamp with time zone, timestamp with time zone, uuid, integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_sofia_receita_atendimentos(_shop_id uuid, _desde timestamp with time zone)
RETURNS TABLE(concluidos bigint, receita numeric)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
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
$$;

COMMENT ON FUNCTION public.brizu_sofia_receita_atendimentos(uuid, timestamp with time zone) IS
  'Brizu: Sofia, atendimentos concluídos e receita (appointments.price) desde _desde (até 180 dias). Só a dona (42501); período inválido 22023. PLANO-BRIZU R24 C.';

REVOKE ALL ON FUNCTION public.brizu_sofia_receita_atendimentos(uuid, timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_receita_atendimentos(uuid, timestamp with time zone) TO authenticated, service_role;

COMMIT;
