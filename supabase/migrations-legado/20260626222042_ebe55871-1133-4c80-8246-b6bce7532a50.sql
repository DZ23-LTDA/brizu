
CREATE OR REPLACE FUNCTION public.get_my_shop_id()
RETURNS uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT s.id
  FROM public.shops s
  WHERE s.owner_id = auth.uid()
     OR EXISTS (
       SELECT 1 FROM public.shop_members m
       WHERE m.shop_id = s.id
         AND m.user_id = auth.uid()
         AND m.role IN ('owner','admin')
     )
  ORDER BY s.created_at ASC
  LIMIT 1
$$;

GRANT EXECUTE ON FUNCTION public.get_my_shop_id() TO authenticated;
