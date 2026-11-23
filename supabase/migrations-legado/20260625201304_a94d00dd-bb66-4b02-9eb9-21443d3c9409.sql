BEGIN;

DROP POLICY IF EXISTS "business_hours public read" ON public.business_hours;

CREATE POLICY "business_hours public read scoped"
  ON public.business_hours
  FOR SELECT
  TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.shops s
      WHERE s.id = business_hours.shop_id
        AND s.plan_status != 'canceled'
    )
  );

COMMENT ON POLICY "business_hours public read scoped" ON public.business_hours IS
  'Leitura pública restrita a lojas com plano não cancelado. Substitui policy antiga sem filtro de tenant.';

COMMIT;