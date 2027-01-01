-- O fuso da loja para as telas do próprio cliente (R62, F3).
--
-- O cliente não lê public.shops (a RLS só libera a equipe), então Meus agendamentos, Histórico,
-- Pontos, Fidelidade e Pacotes não tinham de onde tirar o relógio da loja: mostravam Brasília ou o
-- relógio do aparelho. Agora o fuso vem pelos dois caminhos que já dão ao cliente o NOME da loja:
--   * public.client_booked_shops ganha a coluna timezone, no fim (id e name não mudam de lugar);
--   * public.brizu_meus_pacotes() ganha loja_fuso, no fim. O tipo de retorno muda, por isso a função
--     é recriada, na mesma transação, com a mesma permissão de antes.
-- Quem vê o quê não muda: o filtro de posse é o da 20261124002330 e o da 20261124002720, sem alteração.
-- O fuso não é dado reservado: a página pública da loja já o usa.
-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE VIEW public.client_booked_shops WITH (security_barrier='true', security_invoker='false') AS
 SELECT s.id,
    s.name,
    s.timezone
   FROM public.shops s
  WHERE s.id IN (
     SELECT a.shop_id FROM public.appointments a
       JOIN public.clients c ON c.id = a.client_id AND c.shop_id = a.shop_id
      WHERE (c.auth_user_id = (SELECT auth.uid()) OR c.user_id = (SELECT auth.uid()))
        AND public.eh_cliente_do_usuario(c.id)
     UNION ALL
     SELECT a.shop_id FROM public.appointments a
      WHERE a.agendado_por = (SELECT auth.uid())
        AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por));

COMMENT ON VIEW public.client_booked_shops IS
  'Id, nome e fuso das lojas em que o usuário logado tem agendamento como cliente, mesmo fora da vitrine. Roda com os direitos da dona (security_invoker=false) de propósito: a RLS de shops só libera a equipe; a posse está no filtro por auth.uid(). security_barrier=true.';

DROP FUNCTION public.brizu_meus_pacotes();
CREATE FUNCTION public.brizu_meus_pacotes()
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
  loja_slug text,
  loja_fuso text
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
         sh.slug,
         sh.timezone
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
