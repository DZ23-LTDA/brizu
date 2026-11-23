-- An absolute stock adjustment may legitimately set the final balance to zero.
-- The original integrity migration rejected zero before reaching the kind-specific
-- validation. Replace only the RPC contract; privileges remain service-role-only.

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
DECLARE
  v_product record;
  v_delta numeric(14,3);
  v_id uuid;
  v_existing record;
  v_balance numeric(14,3);
  v_fingerprint text;
BEGIN
  IF _kind NOT IN ('in', 'out', 'adjust') THEN
    RAISE EXCEPTION 'invalid_kind';
  END IF;
  IF _quantity IS NULL THEN
    RAISE EXCEPTION 'invalid_quantity';
  END IF;
  IF _idempotency_key IS NULL
     OR length(_idempotency_key) < 8
     OR length(_idempotency_key) > 120
     OR _idempotency_key !~ '^[A-Za-z0-9_-]+$' THEN
    RAISE EXCEPTION 'invalid_idempotency_key';
  END IF;

  v_fingerprint := jsonb_build_object(
    'created_by', _created_by,
    'kind', _kind,
    'product_id', _product_id,
    'quantity', _quantity,
    'reason', nullif(btrim(coalesce(_reason, '')), '')
  )::text;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(_shop_id::text || ':' || _idempotency_key, 0)
  );

  SELECT sm.id, sm.product_id, sm.idempotency_fingerprint
    INTO v_existing
  FROM public.stock_movements sm
  WHERE sm.shop_id = _shop_id AND sm.idempotency_key = _idempotency_key;

  IF FOUND THEN
    IF v_existing.idempotency_fingerprint IS DISTINCT FROM v_fingerprint THEN
      RAISE EXCEPTION 'idempotency_key_reused';
    END IF;
    SELECT p.stock_qty INTO v_balance
    FROM public.products p
    WHERE p.id = v_existing.product_id AND p.shop_id = _shop_id;
    movement_id := v_existing.id;
    new_balance := coalesce(v_balance, 0);
    idempotent_hit := true;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT p.id, p.shop_id, p.stock_qty, p.active
    INTO v_product
  FROM public.products p
  WHERE p.id = _product_id AND p.shop_id = _shop_id
  FOR UPDATE;

  IF v_product.id IS NULL THEN
    RAISE EXCEPTION 'product_not_found';
  END IF;

  IF _kind = 'in' THEN
    IF _quantity <= 0 THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
    v_delta := _quantity;
  ELSIF _kind = 'out' THEN
    IF _quantity <= 0 THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
    v_delta := -_quantity;
    IF v_product.stock_qty + v_delta < 0 THEN
      RAISE EXCEPTION 'insufficient_stock';
    END IF;
  ELSE
    IF _quantity < 0 THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
    v_delta := _quantity - v_product.stock_qty;
    IF v_delta = 0 THEN RAISE EXCEPTION 'no_stock_change'; END IF;
  END IF;

  INSERT INTO public.stock_movements (
    shop_id, product_id, kind, quantity, reason, created_by,
    idempotency_key, idempotency_fingerprint
  ) VALUES (
    _shop_id, _product_id, _kind,
    CASE WHEN _kind = 'adjust' THEN v_delta ELSE _quantity END,
    nullif(btrim(coalesce(_reason, '')), ''), _created_by,
    _idempotency_key, v_fingerprint
  ) RETURNING id INTO v_id;

  SELECT p.stock_qty INTO v_balance
  FROM public.products p
  WHERE p.id = _product_id AND p.shop_id = _shop_id;

  movement_id := v_id;
  new_balance := v_balance;
  idempotent_hit := false;
  RETURN NEXT;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_stock_movement(uuid,uuid,text,numeric,text,text,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_stock_movement(uuid,uuid,text,numeric,text,text,uuid)
  TO service_role;

DO $verify$
BEGIN
  IF to_regprocedure(
       'public.record_stock_movement(uuid,uuid,text,numeric,text,text,uuid)'
     ) IS NULL THEN
    RAISE EXCEPTION 'inventory_adjust_zero_verification_failed';
  END IF;
END;
$verify$;
