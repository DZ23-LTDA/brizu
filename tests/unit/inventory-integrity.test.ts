import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const route = readFileSync("src/routes/_authenticated/admin/estoque.tsx", "utf8");
const inventoryFunctions = readFileSync("src/lib/inventory-core.functions.ts", "utf8");
const consumptionFunctions = readFileSync("src/lib/consumption.functions.ts", "utf8");
const migration = readFileSync(
  "supabase/migrations/20260921030000_inventory_integrity.sql",
  "utf8",
);
const adjustZeroCorrection = readFileSync(
  "supabase/migrations/20260921050000_inventory_adjust_zero.sql",
  "utf8",
);

describe("inventory integrity contract", () => {
  it("routes every product and stock write through authenticated server functions", () => {
    expect(route).toContain("useServerFn(upsertInventoryItem)");
    expect(route).toContain("useServerFn(recordStockMovement)");
    expect(route).not.toContain('.from("products")');
    expect(route).not.toContain('.from("stock_movements")');
    expect(route).not.toMatch(/stock_qty\s*:\s*(parse|Number)/);
  });

  it("requires an inventory-manager gate before privileged operations", () => {
    expect(inventoryFunctions.match(/can_manage_inventory/g)?.length).toBeGreaterThanOrEqual(7);
    expect(consumptionFunctions.match(/can_manage_inventory/g)?.length).toBeGreaterThanOrEqual(4);
    expect(inventoryFunctions).toContain("idempotencyKey: z.string().regex");
  });

  it("keeps the balance ledger-only and blocks cross-tenant trigger writes", () => {
    expect(migration).toContain("REVOKE INSERT, UPDATE, DELETE ON public.stock_movements");
    expect(migration).toContain("FROM anon, authenticated, service_role");
    expect(migration).toContain("REVOKE INSERT, UPDATE, DELETE ON public.products");
    expect(migration).toContain("where p.id = new.product_id and p.shop_id = new.shop_id");
    expect(migration).toContain("raise exception 'product_shop_mismatch'");
    expect(migration).toContain("raise exception 'insufficient_stock'");
  });

  it("serializes replay keys and binds them to the movement payload", () => {
    expect(migration).toContain("pg_advisory_xact_lock");
    expect(migration).toContain("'created_by', _created_by");
    expect(migration).toContain("'reason', nullif(btrim(coalesce(_reason, '')), '')");
    expect(migration).toContain("idempotency_fingerprint is distinct from v_fingerprint");
    expect(migration).toContain("raise exception 'idempotency_key_reused'");
  });

  it("uses absolute-balance semantics for adjustments and supports decimals", () => {
    expect(route).toContain("Informe o saldo final desejado");
    expect(route).toContain('inputMode="decimal"');
    expect(migration).toContain("v_delta := _quantity - v_product.stock_qty");
    expect(adjustZeroCorrection).toContain("IF _quantity IS NULL THEN");
    expect(adjustZeroCorrection).toContain("IF _quantity < 0 THEN RAISE EXCEPTION");
    expect(adjustZeroCorrection).not.toContain("_quantity IS NULL OR _quantity = 0");
  });
});
