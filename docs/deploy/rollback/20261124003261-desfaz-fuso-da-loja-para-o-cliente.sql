-- Desfaz 20261124003261 (o fuso da loja para as telas do cliente).
-- Primeiro o app (a versão que não lê timezone na view), depois este SQL: sem a coluna, o app novo
-- não lê o nome nem o fuso da loja. Nada gravado se perde.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP VIEW IF EXISTS public.client_booked_shops;
CREATE VIEW public.client_booked_shops WITH (security_barrier='true', security_invoker='false') AS
 SELECT s.id,
    s.name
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
  'Id e nome das lojas em que o usuário logado tem agendamento como cliente (eh_cliente_do_usuario), mesmo fora da vitrine. Roda com os direitos da dona (security_invoker=false) de propósito: a RLS de shops só libera a equipe; a posse está no filtro por auth.uid(). security_barrier=true.';
REVOKE ALL ON TABLE public.client_booked_shops FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.client_booked_shops TO authenticated;
GRANT SELECT ON TABLE public.client_booked_shops TO service_role;

DROP FUNCTION IF EXISTS public.brizu_meus_pacotes();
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

DO $historico$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124003261';
  END IF;
END
$historico$;
COMMIT;
