DROP VIEW IF EXISTS public.v_low_stock;
ALTER TABLE public.products DROP COLUMN IF EXISTS min_qty;
CREATE VIEW public.v_low_stock WITH (security_invoker = true) AS
SELECT p.id, p.shop_id, p.name, p.stock_qty, p.min_stock,
  CASE WHEN p.stock_qty <= 0 THEN 'out_of_stock'
       WHEN p.min_stock > 0 AND p.stock_qty <= p.min_stock THEN 'low'
       ELSE 'ok' END AS alert_level
FROM public.products p
WHERE p.active = true AND (p.stock_qty <= COALESCE(p.min_stock,0) OR p.stock_qty <= 0);
GRANT SELECT ON public.v_low_stock TO authenticated;