-- Migration 237: conserta o efeito colateral da quest234.
--
-- A quest234 tirou do visitante a leitura da tabela `shops` (e de
-- `professionals` / `services`). Tres policies alcancaveis por anon e duas por
-- profissional checavam o tenant com um EXISTS inline sobre essas tabelas.
-- RLS avalia esse subselect COM AS PERMISSOES DE QUEM CHAMA, entao o resultado
-- nao foi "nega a linha": foi ERRO DURO. Provado no ensaio, como anon:
--
--   SELECT * FROM business_hours;
--   ERROR: permission denied for table shops
--
-- Ou seja, a pagina publica da loja perdia o horario de funcionamento com 500,
-- e o marketplace parava de registrar visita (`marketplace_analytics`, que
-- alimenta o `marketplace_ranking`) e de captar lead (`marketplace_leads`).
--
-- A correcao e sempre a mesma: a checagem de tenant vai para uma funcao
-- SECURITY DEFINER, que enxerga a tabela independentemente da RLS de quem
-- chama e devolve so um booleano. Nenhuma policy fica mais permissiva do que
-- era antes da 234 -- elas voltam a fazer exatamente o que ja faziam.

-- ============================================================
-- Helpers
-- ============================================================
CREATE OR REPLACE FUNCTION public.shop_exists(_shop_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = _shop_id);
$function$;

CREATE OR REPLACE FUNCTION public.shop_is_not_canceled(_shop_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.shops s
     WHERE s.id = _shop_id AND s.plan_status <> 'canceled'
  );
$function$;

-- O profissional dono da agenda, ou um membro da loja dele.
CREATE OR REPLACE FUNCTION public.caller_can_see_professional(_professional_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.professionals p
     WHERE p.id = _professional_id
       AND auth.uid() IS NOT NULL
       AND (p.user_id = auth.uid() OR public.is_shop_member(p.shop_id, auth.uid()))
  );
$function$;

-- Idem, porem so o dono da agenda, o dono da loja ou um super_admin --
-- e a regra que ja valia para os tokens de calendario.
CREATE OR REPLACE FUNCTION public.caller_owns_professional_calendar(_professional_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.professionals p
     WHERE p.id = _professional_id
       AND auth.uid() IS NOT NULL
       AND (
         p.user_id = auth.uid()
         OR public.is_shop_owner(p.shop_id, auth.uid())
         OR public.has_role(auth.uid(), 'super_admin'::app_role)
       )
  );
$function$;

REVOKE ALL ON FUNCTION public.shop_exists(uuid)                          FROM PUBLIC;
REVOKE ALL ON FUNCTION public.shop_is_not_canceled(uuid)                 FROM PUBLIC;
REVOKE ALL ON FUNCTION public.caller_can_see_professional(uuid)          FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.caller_owns_professional_calendar(uuid)    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shop_exists(uuid)                       TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.shop_is_not_canceled(uuid)              TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.caller_can_see_professional(uuid)       TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.caller_owns_professional_calendar(uuid) TO authenticated, service_role;

-- ============================================================
-- Policies reescritas (mesma regra, sem depender da RLS do chamador)
-- ============================================================
DROP POLICY IF EXISTS "business_hours public read scoped" ON public.business_hours;
CREATE POLICY "business_hours public read scoped" ON public.business_hours
  FOR SELECT TO anon, authenticated
  USING (public.shop_is_not_canceled(shop_id));

DROP POLICY IF EXISTS "MA: anyone can insert" ON public.marketplace_analytics;
CREATE POLICY "MA: anyone can insert" ON public.marketplace_analytics
  FOR INSERT TO anon, authenticated
  WITH CHECK (shop_id IS NOT NULL AND public.shop_exists(shop_id));

DROP POLICY IF EXISTS "leads: anyone can insert" ON public.marketplace_leads;
CREATE POLICY "leads: anyone can insert" ON public.marketplace_leads
  FOR INSERT TO anon, authenticated
  WITH CHECK (shop_id IS NOT NULL AND public.shop_exists(shop_id));

DROP POLICY IF EXISTS calendar_busy_blocks_read ON public.calendar_busy_blocks;
CREATE POLICY calendar_busy_blocks_read ON public.calendar_busy_blocks
  FOR SELECT TO authenticated
  USING (public.caller_can_see_professional(professional_id));

DROP POLICY IF EXISTS pct_select_owner_only ON public.professional_calendar_tokens;
CREATE POLICY pct_select_owner_only ON public.professional_calendar_tokens
  FOR SELECT TO authenticated
  USING (public.caller_owns_professional_calendar(professional_id));

DROP POLICY IF EXISTS pct_modify_owner_only ON public.professional_calendar_tokens;
CREATE POLICY pct_modify_owner_only ON public.professional_calendar_tokens
  FOR ALL TO authenticated
  USING (public.caller_owns_professional_calendar(professional_id))
  WITH CHECK (public.caller_owns_professional_calendar(professional_id));
