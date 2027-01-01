-- Agenda (/admin/agenda): selo "assinante do clube" para toda a equipe da
-- loja, sem abrir a RLS de subscriptions (que segue só para gerente e para o
-- próprio cliente). Decisão do orquestrador em 2026-12-01.
--
-- brizu_clientes_com_clube(_shop_id, _client_ids) devolve APENAS quais desses
-- clientes têm assinatura ativa NAQUELA loja: nenhum outro dado da assinatura
-- (plano, preço, ciclo) sai. Exige ser da equipe da loja (is_shop_staff com
-- auth.uid()); quem não é recebe 42501. A lista de ids é limitada.
--
-- O índice da "última visita concluída" do cartão da agenda NÃO está aqui:
-- é criado depois do deploy, com CREATE INDEX CONCURRENTLY, por
-- docs/deploy/indices-pos-deploy.sql (decisão do orquestrador em 2026-12-01).

CREATE OR REPLACE FUNCTION public.brizu_clientes_com_clube(_shop_id uuid, _client_ids uuid[])
RETURNS SETOF uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_staff(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF coalesce(array_length(_client_ids, 1), 0) > 500 THEN
    RAISE EXCEPTION 'too many clients' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT DISTINCT s.client_id
      FROM public.subscriptions s
      -- o cliente TAMBÉM tem de ser desta loja (uma assinatura antiga de um
      -- cliente que mudou de loja não confirma nada)
      JOIN public.clients c ON c.id = s.client_id AND c.shop_id = _shop_id
     WHERE s.shop_id = _shop_id
       AND s.client_id = ANY (_client_ids)
       AND s.status = 'active';
END;
$$;

COMMENT ON FUNCTION public.brizu_clientes_com_clube(uuid, uuid[]) IS
  'Agenda: quais destes clientes têm clube ativo nesta loja (só os ids). Exige equipe da loja; não expõe dados da assinatura.';

REVOKE ALL ON FUNCTION public.brizu_clientes_com_clube(uuid, uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.brizu_clientes_com_clube(uuid, uuid[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.brizu_clientes_com_clube(uuid, uuid[]) TO authenticated;
