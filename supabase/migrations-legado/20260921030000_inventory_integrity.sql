-- Inventory integrity boundary: tenant-safe ledger, manager-only writes and
-- idempotency bound to the requested movement payload.

CREATE OR REPLACE FUNCTION public.can_manage_inventory(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT auth.uid() IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM public.shops s
      WHERE s.id = _shop_id AND s.owner_id = auth.uid()
    ) OR EXISTS (
      SELECT 1 FROM public.shop_members sm
      WHERE sm.shop_id = _shop_id
        AND sm.user_id = auth.uid()
        AND sm.role IN ('owner', 'admin', 'manager')
    )
  );
$function$;

REVOKE ALL ON FUNCTION public.can_manage_inventory(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_manage_inventory(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS "Shop members manage products" ON public.products;
DROP POLICY IF EXISTS "products: members read" ON public.products;
DROP POLICY IF EXISTS "products: inventory managers insert" ON public.products;
DROP POLICY IF EXISTS "products: inventory managers update" ON public.products;
DROP POLICY IF EXISTS "products: inventory managers delete" ON public.products;

CREATE POLICY "products: members read" ON public.products
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "products: inventory managers insert" ON public.products
  FOR INSERT TO authenticated
  WITH CHECK (public.can_manage_inventory(shop_id));
CREATE POLICY "products: inventory managers update" ON public.products
  FOR UPDATE TO authenticated
  USING (public.can_manage_inventory(shop_id))
  WITH CHECK (public.can_manage_inventory(shop_id));

-- Metadata remains editable by an inventory manager, but the balance is ledger-only.
REVOKE INSERT, UPDATE, DELETE ON public.products FROM authenticated;
GRANT INSERT (shop_id, name, sku, description, price_cents, cost_cents, min_stock, unit, active)
  ON public.products TO authenticated;
GRANT UPDATE (name, sku, description, price_cents, cost_cents, min_stock, unit, active, updated_at)
  ON public.products TO authenticated;

DROP POLICY IF EXISTS "Shop members manage stock movements" ON public.stock_movements;
DROP POLICY IF EXISTS "stock movements: inventory managers read" ON public.stock_movements;
CREATE POLICY "stock movements: inventory managers read" ON public.stock_movements
  FOR SELECT TO authenticated
  USING (public.can_manage_inventory(shop_id));

REVOKE INSERT, UPDATE, DELETE ON public.stock_movements
  FROM anon, authenticated, service_role;
GRANT SELECT ON public.stock_movements TO authenticated, service_role;

ALTER TABLE public.stock_movements
  ADD COLUMN IF NOT EXISTS idempotency_fingerprint text;

CREATE OR REPLACE FUNCTION public.apply_stock_movement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_delta numeric(14,3);
  v_current numeric(14,3);
begin
  if tg_op = 'INSERT' then
    select p.stock_qty into v_current
    from public.products p
    where p.id = new.product_id and p.shop_id = new.shop_id
    for update;

    if not found then
      raise exception 'product_shop_mismatch';
    end if;

    v_delta := case
      when new.kind = 'out' then -abs(new.quantity)
      when new.kind = 'in' then abs(new.quantity)
      else new.quantity
    end;
    if v_current + v_delta < 0 then
      raise exception 'insufficient_stock';
    end if;

    update public.products
      set stock_qty = v_current + v_delta, updated_at = now()
      where id = new.product_id and shop_id = new.shop_id;
  elsif tg_op = 'DELETE' then
    select p.stock_qty into v_current
    from public.products p
    where p.id = old.product_id and p.shop_id = old.shop_id
    for update;

    if not found then
      raise exception 'product_shop_mismatch';
    end if;

    v_delta := case
      when old.kind = 'out' then -abs(old.quantity)
      when old.kind = 'in' then abs(old.quantity)
      else old.quantity
    end;
    if v_current - v_delta < 0 then
      raise exception 'movement_reversal_would_make_stock_negative';
    end if;

    update public.products
      set stock_qty = v_current - v_delta, updated_at = now()
      where id = old.product_id and shop_id = old.shop_id;
  end if;
  return coalesce(new, old);
end;
$function$;

REVOKE ALL ON FUNCTION public.apply_stock_movement() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_stock_movement() TO service_role;

CREATE OR REPLACE FUNCTION public.record_stock_movement(
  _shop_id uuid,
  _product_id uuid,
  _kind text,
  _quantity numeric,
  _idempotency_key text DEFAULT NULL,
  _reason text DEFAULT NULL,
  _created_by uuid DEFAULT NULL
)
RETURNS TABLE (movement_id uuid, new_balance numeric, idempotent_hit boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_product record;
  v_delta numeric(14,3);
  v_id uuid;
  v_existing record;
  v_balance numeric(14,3);
  v_fingerprint text;
begin
  if _kind not in ('in', 'out', 'adjust') then
    raise exception 'invalid_kind';
  end if;
  if _quantity is null or _quantity = 0 then
    raise exception 'invalid_quantity';
  end if;
  if _idempotency_key is null
     or length(_idempotency_key) < 8
     or length(_idempotency_key) > 120
     or _idempotency_key !~ '^[A-Za-z0-9_-]+$' then
    raise exception 'invalid_idempotency_key';
  end if;

  v_fingerprint := jsonb_build_object(
    'created_by', _created_by,
    'kind', _kind,
    'product_id', _product_id,
    'quantity', _quantity,
    'reason', nullif(btrim(coalesce(_reason, '')), '')
  )::text;

  -- Serializes every replay of a key, including attempts against another product.
  perform pg_advisory_xact_lock(
    hashtextextended(_shop_id::text || ':' || _idempotency_key, 0)
  );

  select sm.id, sm.product_id, sm.idempotency_fingerprint
    into v_existing
  from public.stock_movements sm
  where sm.shop_id = _shop_id and sm.idempotency_key = _idempotency_key;

  if found then
    if v_existing.idempotency_fingerprint is distinct from v_fingerprint then
      raise exception 'idempotency_key_reused';
    end if;
    select p.stock_qty into v_balance
    from public.products p
    where p.id = v_existing.product_id and p.shop_id = _shop_id;
    movement_id := v_existing.id;
    new_balance := coalesce(v_balance, 0);
    idempotent_hit := true;
    return next;
    return;
  end if;

  select p.id, p.shop_id, p.stock_qty, p.active
    into v_product
  from public.products p
  where p.id = _product_id and p.shop_id = _shop_id
  for update;

  if v_product.id is null then
    raise exception 'product_not_found';
  end if;

  if _kind = 'in' then
    if _quantity <= 0 then raise exception 'invalid_quantity'; end if;
    v_delta := _quantity;
  elsif _kind = 'out' then
    if _quantity <= 0 then raise exception 'invalid_quantity'; end if;
    v_delta := -_quantity;
    if v_product.stock_qty + v_delta < 0 then
      raise exception 'insufficient_stock';
    end if;
  else
    if _quantity < 0 then raise exception 'invalid_quantity'; end if;
    v_delta := _quantity - v_product.stock_qty;
    if v_delta = 0 then raise exception 'no_stock_change'; end if;
  end if;

  insert into public.stock_movements (
    shop_id, product_id, kind, quantity, reason, created_by,
    idempotency_key, idempotency_fingerprint
  ) values (
    _shop_id, _product_id, _kind,
    case when _kind = 'adjust' then v_delta else _quantity end,
    nullif(btrim(coalesce(_reason, '')), ''), _created_by,
    _idempotency_key, v_fingerprint
  ) returning id into v_id;

  select p.stock_qty into v_balance
  from public.products p
  where p.id = _product_id and p.shop_id = _shop_id;

  movement_id := v_id;
  new_balance := v_balance;
  idempotent_hit := false;
  return next;
end;
$function$;

REVOKE ALL ON FUNCTION public.record_stock_movement(uuid,uuid,text,numeric,text,text,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_stock_movement(uuid,uuid,text,numeric,text,text,uuid)
  TO service_role;

DO $verify$
BEGIN
  IF to_regprocedure('public.can_manage_inventory(uuid)') IS NULL
     OR to_regprocedure('public.record_stock_movement(uuid,uuid,text,numeric,text,text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'inventory_integrity_verification_failed';
  END IF;
END;
$verify$;
