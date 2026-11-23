
-- Comandas
CREATE TABLE public.comandas (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  appointment_id uuid REFERENCES public.appointments(id) ON DELETE SET NULL,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  professional_id uuid REFERENCES public.professionals(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','canceled')),
  payment_method text CHECK (payment_method IN ('cash','pix','credit','debit','other')),
  total_cents int NOT NULL DEFAULT 0,
  discount_cents int NOT NULL DEFAULT 0,
  notes text,
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  opened_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_comandas_shop_status ON public.comandas(shop_id, status);
CREATE INDEX idx_comandas_appointment ON public.comandas(appointment_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.comandas TO authenticated;
GRANT ALL ON public.comandas TO service_role;
ALTER TABLE public.comandas ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Shop members manage comandas" ON public.comandas FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

CREATE TRIGGER set_comandas_updated_at BEFORE UPDATE ON public.comandas
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Items
CREATE TABLE public.comanda_items (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  comanda_id uuid NOT NULL REFERENCES public.comandas(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('service','product','other')),
  service_id uuid REFERENCES public.services(id) ON DELETE SET NULL,
  name text NOT NULL,
  unit_price_cents int NOT NULL DEFAULT 0,
  quantity int NOT NULL DEFAULT 1 CHECK (quantity > 0),
  total_cents int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_comanda_items_comanda ON public.comanda_items(comanda_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.comanda_items TO authenticated;
GRANT ALL ON public.comanda_items TO service_role;
ALTER TABLE public.comanda_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Shop members manage comanda items" ON public.comanda_items FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

-- Recalculate comanda total when items change
CREATE OR REPLACE FUNCTION public.recalc_comanda_total()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _cid uuid; _sum int;
BEGIN
  _cid := COALESCE(NEW.comanda_id, OLD.comanda_id);
  SELECT COALESCE(SUM(total_cents), 0) INTO _sum
    FROM public.comanda_items WHERE comanda_id = _cid;
  UPDATE public.comandas SET total_cents = _sum, updated_at = now() WHERE id = _cid;
  RETURN NEW;
END $$;

CREATE TRIGGER comanda_items_recalc
  AFTER INSERT OR UPDATE OR DELETE ON public.comanda_items
  FOR EACH ROW EXECUTE FUNCTION public.recalc_comanda_total();

-- On close: finance entry
CREATE OR REPLACE FUNCTION public.on_comanda_closed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _cat_id uuid; _net int;
BEGIN
  IF NEW.status = 'closed' AND (OLD.status IS DISTINCT FROM 'closed') THEN
    _net := GREATEST(0, NEW.total_cents - COALESCE(NEW.discount_cents, 0));
    IF _net > 0 THEN
      SELECT id INTO _cat_id FROM public.finance_categories
        WHERE shop_id = NEW.shop_id AND kind = 'income' AND lower(name) = 'comandas' LIMIT 1;
      IF _cat_id IS NULL THEN
        INSERT INTO public.finance_categories (shop_id, name, kind, color)
          VALUES (NEW.shop_id, 'Comandas', 'income', '#0ea5e9')
          RETURNING id INTO _cat_id;
      END IF;
      INSERT INTO public.finance_entries (shop_id, category_id, kind, amount_cents, description, entry_date)
        VALUES (NEW.shop_id, _cat_id, 'income', _net,
                'Comanda ' || substr(NEW.id::text,1,8) || COALESCE(' • '||NEW.payment_method, ''),
                COALESCE(NEW.closed_at, now())::date);
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER comandas_on_close
  AFTER UPDATE ON public.comandas
  FOR EACH ROW EXECUTE FUNCTION public.on_comanda_closed();
