-- 1) suppliers
CREATE TABLE public.suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  contact_name TEXT,
  phone TEXT,
  email TEXT,
  document TEXT,
  notes TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX suppliers_shop_idx ON public.suppliers(shop_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.suppliers TO authenticated;
GRANT ALL ON public.suppliers TO service_role;
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "suppliers shop members" ON public.suppliers FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER suppliers_set_updated_at BEFORE UPDATE ON public.suppliers
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 2) equipment
CREATE TABLE public.equipment (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  brand TEXT,
  serial_number TEXT,
  purchase_date DATE,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','maintenance','broken','retired')),
  notes TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX equipment_shop_idx ON public.equipment(shop_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.equipment TO authenticated;
GRANT ALL ON public.equipment TO service_role;
ALTER TABLE public.equipment ENABLE ROW LEVEL SECURITY;
CREATE POLICY "equipment shop members" ON public.equipment FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER equipment_set_updated_at BEFORE UPDATE ON public.equipment
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 3) client_groups
CREATE TABLE public.client_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  color TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, name)
);
CREATE INDEX client_groups_shop_idx ON public.client_groups(shop_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.client_groups TO authenticated;
GRANT ALL ON public.client_groups TO service_role;
ALTER TABLE public.client_groups ENABLE ROW LEVEL SECURITY;
CREATE POLICY "client_groups shop members" ON public.client_groups FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER client_groups_set_updated_at BEFORE UPDATE ON public.client_groups
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.client_group_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.client_groups(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (group_id, client_id)
);
CREATE INDEX client_group_members_shop_idx ON public.client_group_members(shop_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.client_group_members TO authenticated;
GRANT ALL ON public.client_group_members TO service_role;
ALTER TABLE public.client_group_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY "client_group_members shop members" ON public.client_group_members FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

-- 4) business_hours
CREATE TABLE public.business_hours (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  opens_at TIME,
  closes_at TIME,
  break_start TIME,
  break_end TIME,
  closed BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, weekday)
);
CREATE INDEX business_hours_shop_idx ON public.business_hours(shop_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.business_hours TO authenticated;
GRANT SELECT ON public.business_hours TO anon;
GRANT ALL ON public.business_hours TO service_role;
ALTER TABLE public.business_hours ENABLE ROW LEVEL SECURITY;
CREATE POLICY "business_hours public read" ON public.business_hours FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "business_hours shop members write" ON public.business_hours FOR INSERT TO authenticated WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "business_hours shop members update" ON public.business_hours FOR UPDATE TO authenticated USING (public.is_shop_member(shop_id, auth.uid())) WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "business_hours shop members delete" ON public.business_hours FOR DELETE TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER business_hours_set_updated_at BEFORE UPDATE ON public.business_hours
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();