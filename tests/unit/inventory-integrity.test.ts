import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { compacto, funcao, permissoes, SCHEMA_BRIZU } from "../support/schema-brizu";

const route = readFileSync("src/routes/_authenticated/admin/estoque.tsx", "utf8");
const inventoryFunctions = readFileSync("src/lib/loja/inventory-core.functions.ts", "utf8");
const consumptionFunctions = readFileSync("src/lib/financeiro/consumption.functions.ts", "utf8");
// O Brizu começa no schema inicial (estado final da produção): as regras abaixo
// eram escritas nas migrações legadas 20260921030000_inventory_integrity e
// 20260921050000_inventory_adjust_zero; aqui conferimos o resultado final.
const migration = compacto(SCHEMA_BRIZU).toLowerCase();
const adjustZeroCorrection = compacto(funcao("public.record_stock_movement")).toLowerCase();
const normal = (t: string) => compacto(t).toLowerCase();

describe("inventory integrity contract", () => {
  it("routes every product and stock write through authenticated server functions", () => {
    expect(route).toContain("useServerFn(upsertInventoryItem)");
    expect(route).toContain("useServerFn(recordStockMovement)");
    expect(route).not.toContain('.from("products")');
    expect(route).not.toContain('.from("stock_movements")');
    expect(route).not.toMatch(/stock_qty\s*:\s*(parse|Number)/);
  });

  it("requires an inventory-manager gate before privileged operations", () => {
    // estoque: CADA handler passa pela guarda (listar, gravar item, movimentar)
    const handlersDoEstoque = inventoryFunctions.split(".handler(").slice(1);
    expect(handlersDoEstoque.length).toBeGreaterThanOrEqual(3);
    for (const h of handlersDoEstoque) expect(h).toContain("can_manage_inventory");
    // consumo: os dois handlers dos modelos de consumo passam pela guarda; o do
    // status do atendimento tem a guarda própria da agenda
    for (const nome of ["listConsumptionTemplates", "replaceConsumptionTemplates"]) {
      const fn = consumptionFunctions.slice(consumptionFunctions.indexOf(`export const ${nome}`));
      expect(fn.slice(0, fn.indexOf("export const", 1)), nome).toContain("can_manage_inventory");
    }
    expect(inventoryFunctions).toContain("idempotencyKey: z.string().regex");
  });

  it("keeps the balance ledger-only and blocks cross-tenant trigger writes", () => {
    // stock_movements: navegador e servidor só leem; ninguém grava direto.
    const movimentos = permissoes("ON TABLE public.stock_movements ");
    expect(movimentos.length).toBeGreaterThan(0);
    for (const linha of movimentos) {
      expect(linha).toMatch(
        /^GRANT SELECT ON TABLE public\.stock_movements TO (authenticated|service_role);$/,
      );
    }
    // products: o navegador edita colunas comuns, nunca o saldo (stock_qty).
    const produtos = permissoes("ON TABLE public.products TO authenticated");
    expect(produtos).toContain("GRANT SELECT ON TABLE public.products TO authenticated;");
    expect(
      produtos.some((l) => /^GRANT (INSERT|UPDATE|DELETE|ALL)[, ]/.test(l) && !l.includes("(")),
    ).toBe(false);
    expect(produtos.some((l) => l.includes("stock_qty"))).toBe(false);
    expect(migration).toContain(normal("where p.id = new.product_id and p.shop_id = new.shop_id"));
    expect(migration).toContain(normal("raise exception 'product_shop_mismatch'"));
    expect(migration).toContain(normal("raise exception 'insufficient_stock'"));
  });

  it("serializes replay keys and binds them to the movement payload", () => {
    expect(migration).toContain(normal("pg_advisory_xact_lock"));
    expect(migration).toContain(normal("'created_by', _created_by"));
    expect(migration).toContain(normal("'reason', nullif(btrim(coalesce(_reason, '')), '')"));
    expect(migration).toContain(normal("idempotency_fingerprint is distinct from v_fingerprint"));
    expect(migration).toContain(normal("raise exception 'idempotency_key_reused'"));
  });

  it("uses absolute-balance semantics for adjustments and supports decimals", () => {
    expect(route).toContain("Informe o saldo final desejado");
    expect(route).toContain('inputMode="decimal"');
    expect(migration).toContain(normal("v_delta := _quantity - v_product.stock_qty"));
    expect(adjustZeroCorrection).toContain(normal("IF _quantity IS NULL THEN"));
    expect(adjustZeroCorrection).toContain(normal("IF _quantity < 0 THEN RAISE EXCEPTION"));
    expect(adjustZeroCorrection).not.toContain(normal("_quantity IS NULL OR _quantity = 0"));
  });
});
