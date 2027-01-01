-- /app/pacotes: os pacotes do PRÓPRIO cliente, em todas as lojas.
--
-- Antes: listMyPackages (src/lib/packages.functions.ts) lia
-- public.client_packages com embed de service_packages e shops pelo token do
-- cliente. As três tabelas só têm políticas de leitura para a equipe
-- ("ClientPkg: staff read", "managers manage packages", "Shops: members/owner
-- read"), então o cliente com pacote ativo via "Você ainda não tem pacotes
-- ativos". Decisão do orquestrador: não abrir a RLS das três tabelas; uma
-- função só de leitura com os campos mínimos.
--
-- Agora public.brizu_meus_pacotes():
--   * SECURITY DEFINER, STABLE, search_path pg_catalog; leitura pura;
--   * posse por public.eh_cliente_do_usuario(cp.client_id) (auth.uid(), os dois
--     vínculos da ficha), o mesmo predicado das views da 20261124001870;
--     a consulta parte das fichas do próprio usuário (índices de clients por
--     auth_user_id e user_id);
--   * a compra (client_packages) tem de ser da MESMA loja da ficha; pacote e
--     serviços só entram se forem dessa loja. Chaves estrangeiras independentes
--     não podem levar ao cliente o nome de um recurso de outra loja por uma
--     função que roda com os direitos da dona. Compra coerente com um pacote de
--     outra loja (dado legado) continua aparecendo, como "Pacote" e sem
--     serviços: as sessões pagas do cliente não somem da tela;
--   * só os campos que a tela usa: status, sessões (total e usadas), compra e
--     validade, nome e descrição do pacote, nomes dos serviços do pacote, nome e
--     slug da loja. Nada de preço, client_id, package_id ou dado interno;
--   * sem sessão (anon ou auth.uid() nulo): 42501;
--   * EXECUTE só para authenticated e service_role.
-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;

CREATE OR REPLACE FUNCTION public.brizu_meus_pacotes()
RETURNS TABLE(
  id uuid,
  status text,
  total_sessoes integer,
  sessoes_usadas integer,
  comprado_em timestamp with time zone,
  vence_em timestamp with time zone,
  pacote text,
  descricao text,
  servicos text[],
  loja text,
  loja_slug text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'pacotes: entre na sua conta' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH minhas_fichas AS (
    SELECT c.id, c.shop_id
      FROM public.clients c
     WHERE (c.auth_user_id = auth.uid() OR c.user_id = auth.uid())
       AND public.eh_cliente_do_usuario(c.id)
  )
  SELECT cp.id,
         cp.status,
         cp.total_sessions,
         cp.sessions_used,
         cp.purchased_at,
         cp.expires_at,
         coalesce(sp.name, 'Pacote'),
         sp.description,
         coalesce(
           (SELECT array_agg(s.name ORDER BY s.name)
              FROM public.services s
             WHERE s.id = ANY (sp.service_ids)
               AND s.shop_id = cp.shop_id),
           '{}'::text[]),
         sh.name,
         sh.slug
    FROM minhas_fichas f
    JOIN public.client_packages cp ON cp.client_id = f.id AND cp.shop_id = f.shop_id
    LEFT JOIN public.service_packages sp ON sp.id = cp.package_id AND sp.shop_id = cp.shop_id
    JOIN public.shops sh ON sh.id = cp.shop_id
   ORDER BY cp.purchased_at DESC, cp.id DESC;
END;
$$;

COMMENT ON FUNCTION public.brizu_meus_pacotes() IS
  'Brizu: pacotes do próprio cliente (fichas ligadas ao auth.uid(), em todas as lojas), só com os campos da tela /app/pacotes; pacote, serviços e loja da mesma loja da ficha. Sem sessão: 42501. Só leitura.';

REVOKE ALL ON FUNCTION public.brizu_meus_pacotes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_meus_pacotes() TO authenticated, service_role;

COMMIT;
