
-- ============ B02: professional_calendar_tokens ============
DROP POLICY IF EXISTS "Pro can view own calendar tokens" ON public.professional_calendar_tokens;
DROP POLICY IF EXISTS "Pro can delete own calendar tokens" ON public.professional_calendar_tokens;

CREATE POLICY "pct_select_scoped"
ON public.professional_calendar_tokens
FOR SELECT TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM public.professionals p
    WHERE p.id = professional_calendar_tokens.professional_id
      AND (
        p.user_id = auth.uid()
        OR public.is_shop_member(p.shop_id, auth.uid())
        OR public.has_role(auth.uid(), 'super_admin'::app_role)
      )
  )
);

CREATE POLICY "pct_modify_scoped"
ON public.professional_calendar_tokens
FOR ALL TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM public.professionals p
    WHERE p.id = professional_calendar_tokens.professional_id
      AND (
        p.user_id = auth.uid()
        OR public.is_shop_member(p.shop_id, auth.uid())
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
        OR public.is_shop_member(p.shop_id, auth.uid())
        OR public.has_role(auth.uid(), 'super_admin'::app_role)
      )
  )
);

-- ============ B03: storage client-photos ============
DROP POLICY IF EXISTS "client_photos_member_select" ON storage.objects;
DROP POLICY IF EXISTS "client_photos_member_write" ON storage.objects;
DROP POLICY IF EXISTS "client_photos_member_delete" ON storage.objects;

CREATE POLICY "client_photos_member_select"
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'client-photos'
  AND public.is_shop_member(
    NULLIF(split_part(name, '/', 1), '')::uuid,
    auth.uid()
  )
);

CREATE POLICY "client_photos_member_write"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'client-photos'
  AND public.is_shop_member(
    NULLIF(split_part(name, '/', 1), '')::uuid,
    auth.uid()
  )
);

CREATE POLICY "client_photos_member_update"
ON storage.objects FOR UPDATE TO authenticated
USING (
  bucket_id = 'client-photos'
  AND public.is_shop_member(
    NULLIF(split_part(name, '/', 1), '')::uuid,
    auth.uid()
  )
)
WITH CHECK (
  bucket_id = 'client-photos'
  AND public.is_shop_member(
    NULLIF(split_part(name, '/', 1), '')::uuid,
    auth.uid()
  )
);

CREATE POLICY "client_photos_member_delete"
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'client-photos'
  AND public.is_shop_member(
    NULLIF(split_part(name, '/', 1), '')::uuid,
    auth.uid()
  )
);
