-- Desfaz 20261124003336. Primeiro o app (ele chama brizu_minhas_fichas). REABRE à conta ligada só pelo
-- telefone o cadastro, os pontos, os pacotes e o histórico de quem usava o número antes.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS brizu_horario_de_antes_nao_muda ON public.appointments;
DROP FUNCTION IF EXISTS private.brizu_horario_de_antes_nao_muda();
ALTER POLICY "customers read own appointments" ON public.appointments
  USING (public.eh_agendamento_do_usuario(client_id, agendado_por));
ALTER POLICY "Cli: staff read" ON public.clients
  USING ((public.is_shop_staff(shop_id, (SELECT auth.uid())) OR (user_id = (SELECT auth.uid()))));
ALTER POLICY "Cli: public booking self read" ON public.clients
  USING (((auth_user_id = (SELECT auth.uid())) OR (user_id = (SELECT auth.uid()))));
ALTER POLICY "Cli: public booking self update" ON public.clients
  USING (((auth_user_id = (SELECT auth.uid())) OR (user_id = (SELECT auth.uid()))))
  WITH CHECK (((auth_user_id = (SELECT auth.uid())) OR (user_id = (SELECT auth.uid()))));
ALTER POLICY loyalty_accounts_visible_in_tenant ON public.loyalty_accounts
  USING (public.is_shop_member(shop_id, auth.uid()) OR public.eh_cliente_do_usuario(client_id));
ALTER POLICY loyalty_transactions_visible_in_tenant ON public.loyalty_transactions
  USING (public.is_shop_member(shop_id, auth.uid()) OR public.eh_cliente_do_usuario(client_id));
ALTER POLICY "club subscriptions visible in tenant" ON public.subscriptions
  USING (public.is_shop_manager(shop_id, auth.uid()) OR public.eh_cliente_do_usuario(client_id));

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

CREATE OR REPLACE FUNCTION private.brizu_horario_a_conferir(_appointment_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce((
    SELECT CASE
             WHEN x.conta IS NULL THEN a.created_at < now() - interval '90 days'
             -- o que a própria conta marcou é dela
             WHEN a.agendado_por = x.conta THEN false
             ELSE x.corte <> '-infinity'
                  -- corte sem data ('infinity'): conta de hoje para trás
                  AND a.created_at < coalesce(nullif(x.corte, 'infinity'), now()) - interval '90 days'
           END
      FROM public.appointments a
      JOIN public.clients c ON c.id = a.client_id
     CROSS JOIN LATERAL (
       SELECT coalesce(c.auth_user_id, c.user_id) AS conta,
              private.brizu_ficha_corte(c.id, coalesce(c.auth_user_id, c.user_id)) AS corte
     ) x
     WHERE a.id = _appointment_id
  ), false)
$$;

DROP FUNCTION IF EXISTS public.brizu_minhas_fichas();
DROP FUNCTION IF EXISTS public.brizu_horario_mostra(uuid);
DROP FUNCTION IF EXISTS public.brizu_ficha_aberta_no_atendimento(uuid);
DROP FUNCTION IF EXISTS public.brizu_ficha_mostra(uuid, timestamptz);

NOTIFY pgrst, 'reload schema';
COMMIT;
