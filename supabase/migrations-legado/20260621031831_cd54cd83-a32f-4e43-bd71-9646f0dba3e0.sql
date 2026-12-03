
CREATE TABLE public.products (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name text NOT NULL,
  sku text,
  description text,
  price_cents int NOT NULL DEFAULT 0,
  cost_cents int NOT NULL DEFAULT 0,
  stock_qty int NOT NULL DEFAULT 0,
  min_stock int NOT NULL DEFAULT 0,
  unit text NOT NULL DEFAULT 'un',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_products_shop ON public.products(shop_id) WHERE active;
CREATE UNIQUE INDEX idx_products_shop_sku ON public.products(shop_id, sku) WHERE sku IS NOT NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.products TO authenticated;
GRANT ALL ON public.products TO service_role;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Shop members manage products" ON public.products FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

CREATE TRIGGER set_products_updated_at BEFORE UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.stock_movements (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('in','out','adjust')),
  quantity int NOT NULL CHECK (quantity <> 0),
  reason text,
  comanda_id uuid REFERENCES public.comandas(id) ON DELETE SET NULL,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_stock_movements_product ON public.stock_movements(product_id, created_at DESC);
CREATE INDEX idx_stock_movements_shop ON public.stock_movements(shop_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.stock_movements TO authenticated;
GRANT ALL ON public.stock_movements TO service_role;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Shop members manage stock movements" ON public.stock_movements FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

CREATE OR REPLACE FUNCTION public.apply_stock_movement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _delta int;
BEGIN
  IF TG_OP = 'INSERT' THEN
    _delta := CASE WHEN NEW.kind = 'out' THEN -abs(NEW.quantity)
                   WHEN NEW.kind = 'in'  THEN  abs(NEW.quantity)
                   ELSE NEW.quantity END;
    UPDATE public.products
      SET stock_qty = stock_qty + _delta, updated_at = now()
      WHERE id = NEW.product_id;
  ELSIF TG_OP = 'DELETE' THEN
    _delta := CASE WHEN OLD.kind = 'out' THEN -abs(OLD.quantity)
                   WHEN OLD.kind = 'in'  THEN  abs(OLD.quantity)
                   ELSE OLD.quantity END;
    UPDATE public.products
      SET stock_qty = stock_qty - _delta, updated_at = now()
      WHERE id = OLD.product_id;
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;

CREATE TRIGGER stock_movements_apply
  AFTER INSERT OR DELETE ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.apply_stock_movement();

ALTER TABLE public.comanda_items
  ADD COLUMN IF NOT EXISTS product_id uuid REFERENCES public.products(id) ON DELETE SET NULL;
