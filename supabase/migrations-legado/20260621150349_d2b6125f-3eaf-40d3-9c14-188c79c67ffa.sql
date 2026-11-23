DROP VIEW IF EXISTS public.v_low_stock;
CREATE VIEW public.v_low_stock WITH (security_invoker = true) AS
SELECT p.id, p.shop_id, p.name, p.stock_qty, p.min_qty,
  CASE WHEN p.stock_qty <= 0 THEN 'out_of_stock'
       WHEN p.min_qty > 0 AND p.stock_qty <= p.min_qty THEN 'low'
       ELSE 'ok' END AS alert_level
FROM public.products p
WHERE p.active = true AND (p.stock_qty <= COALESCE(p.min_qty,0) OR p.stock_qty <= 0);
GRANT SELECT ON public.v_low_stock TO authenticated;