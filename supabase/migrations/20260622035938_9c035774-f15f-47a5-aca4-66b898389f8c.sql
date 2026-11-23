-- BLOCO 01: professional_calendar_tokens — remove acesso de shop_member,
-- mantém apenas profissional dono OR owner da loja OR super_admin
DROP POLICY IF EXISTS pct_select_scoped ON public.professional_calendar_tokens;
DROP POLICY IF EXISTS pct_modify_scoped ON public.professional_calendar_tokens;

CREATE POLICY pct_select_owner_only ON public.professional_calendar_tokens
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.professionals p
      WHERE p.id = professional_calendar_tokens.professional_id
        AND (
          p.user_id = auth.uid()
          OR public.is_shop_owner(p.shop_id, auth.uid())
          OR public.has_role(auth.uid(), 'super_admin'::app_role)
        )
    )
  );

CREATE POLICY pct_modify_owner_only ON public.professional_calendar_tokens
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.professionals p
      WHERE p.id = professional_calendar_tokens.professional_id
        AND (
          p.user_id = auth.uid()
          OR public.is_shop_owner(p.shop_id, auth.uid())
          OR public.has_role(auth.uid(), 'super_admin'::app_role)
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.professionals p
      WHERE p.id = professional_calendar_tokens.professional_id
        AND (
          p.user_id = auth.uid()
          OR public.is_shop_owner(p.shop_id, auth.uid())
          OR public.has_role(auth.uid(), 'super_admin'::app_role)
        )
    )
  );

-- BLOCO 03: integration_providers — remove SELECT para members; apenas owner ou super_admin
DROP POLICY IF EXISTS "members read providers" ON public.integration_providers;
DROP POLICY IF EXISTS "owners manage providers" ON public.integration_providers;

CREATE POLICY ip_owner_only ON public.integration_providers
  FOR ALL TO authenticated
  USING (
    public.is_shop_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::app_role)
  )
  WITH CHECK (
    public.is_shop_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::app_role)
  );