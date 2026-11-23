import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

// ============================================================
// Inventory Core (§28): autoridade única de itens/suppliers/estoque.
// Balance NUNCA controlado pelo frontend — toda movimentação passa
// pelo RPC record_stock_movement (transacional, auditado, idempotente).
// Unidades decimais (ml/g/kg/l) suportadas (§29).
// ============================================================

const uuid = z.string().uuid();
const UNITS = ["un", "ml", "l", "g", "kg", "cx", "pct", "fr"] as const;

function alertLevel(stockQty: number, minStock: number): "out_of_stock" | "low" | "ok" {
  if (stockQty <= 0) return "out_of_stock";
  if (minStock > 0 && stockQty <= minStock) return "low";
  return "ok";
}

/** Lista itens do inventário com balance e alerta de estoque mínimo. */
export const listInventoryItems = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; includeInactive?: boolean; lowOnly?: boolean }) =>
    z
      .object({
        shopId: uuid,
        includeInactive: z.boolean().optional(),
        lowOnly: z.boolean().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: canManage, error: accessError } = await context.supabase.rpc(
      "can_manage_inventory" as never,
      { _shop_id: data.shopId } as never,
    );
    if (accessError || (canManage as boolean | null) !== true) throw new Error("forbidden");

    let q = context.supabase
      .from("products")
      .select(
        "id, name, sku, unit, price_cents, cost_cents, stock_qty, min_stock, active, updated_at",
      )
      .eq("shop_id", data.shopId)
      .order("name", { ascending: true });
    if (!data.includeInactive) q = q.eq("active", true);
    const { data: rows, error } = await q;
    if (error) throw error;
    const items = (rows ?? []).map((r) => ({
      ...r,
      alert_level: alertLevel(Number(r.stock_qty), Number(r.min_stock)),
    }));
    return {
      items: data.lowOnly ? items.filter((i) => i.alert_level !== "ok") : items,
    };
  });

/** Cria/atualiza item (sem tocar em stock_qty — balance é autoridade do RPC). */
export const upsertInventoryItem = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      shopId: string;
      id?: string;
      name: string;
      sku?: string | null;
      unit?: (typeof UNITS)[number];
      priceCents?: number;
      costCents?: number;
      minStock?: number;
      active?: boolean;
    }) =>
      z
        .object({
          shopId: uuid,
          id: uuid.optional(),
          name: z.string().min(2).max(120),
          sku: z.string().max(60).nullable().optional(),
          unit: z.enum(UNITS).optional(),
          priceCents: z.number().int().min(0).max(100_000_000).optional(),
          costCents: z.number().int().min(0).max(100_000_000).optional(),
          minStock: z.number().min(0).max(1_000_000).optional(),
          active: z.boolean().optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: canManage, error: accessError } = await context.supabase.rpc(
      "can_manage_inventory" as never,
      { _shop_id: data.shopId } as never,
    );
    if (accessError || (canManage as boolean | null) !== true) throw new Error("forbidden");

    if (data.id) {
      const patch: {
        name: string;
        sku?: string | null;
        unit?: string;
        price_cents?: number;
        cost_cents?: number;
        min_stock?: number;
        active?: boolean;
        updated_at: string;
      } = { name: data.name, updated_at: new Date().toISOString() };
      if (data.sku !== undefined) patch.sku = data.sku;
      if (data.unit) patch.unit = data.unit;
      if (data.priceCents !== undefined) patch.price_cents = data.priceCents;
      if (data.costCents !== undefined) patch.cost_cents = data.costCents;
      if (data.minStock !== undefined) patch.min_stock = data.minStock;
      if (data.active !== undefined) patch.active = data.active;
      const { data: row, error } = await context.supabase
        .from("products")
        .update(patch)
        .eq("id", data.id)
        .eq("shop_id", data.shopId)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      if (!row) return { ok: false as const, code: "NOT_FOUND" };
      return { ok: true as const, code: "ITEM_UPDATED", itemId: data.id };
    }
    const insert: {
      shop_id: string;
      name: string;
      sku?: string | null;
      unit?: string;
      price_cents?: number;
      cost_cents?: number;
      min_stock?: number;
    } = { shop_id: data.shopId, name: data.name };
    if (data.sku !== undefined) insert.sku = data.sku;
    if (data.unit) insert.unit = data.unit;
    if (data.priceCents !== undefined) insert.price_cents = data.priceCents;
    if (data.costCents !== undefined) insert.cost_cents = data.costCents;
    if (data.minStock !== undefined) insert.min_stock = data.minStock;
    const { data: row, error } = await context.supabase
      .from("products")
      .insert(insert)
      .select("id")
      .single();
    if (error) throw error;
    return { ok: true as const, code: "ITEM_CREATED", itemId: row.id };
  });

/** Ativa/desativa item — sem hard-delete (histórico de movimentações preservado). */
export const setInventoryItemActive = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; itemId: string; active: boolean }) =>
    z.object({ shopId: uuid, itemId: uuid, active: z.boolean() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: canManage, error: accessError } = await context.supabase.rpc(
      "can_manage_inventory" as never,
      { _shop_id: data.shopId } as never,
    );
    if (accessError || (canManage as boolean | null) !== true) throw new Error("forbidden");

    const { data: row, error } = await context.supabase
      .from("products")
      .update({ active: data.active, updated_at: new Date().toISOString() })
      .eq("id", data.itemId)
      .eq("shop_id", data.shopId)
      .select("id")
      .maybeSingle();
    if (error) throw error;
    if (!row) return { ok: false as const, code: "NOT_FOUND" };
    return { ok: true as const, code: data.active ? "ITEM_ACTIVATED" : "ITEM_DEACTIVATED" };
  });

/** Lista fornecedores do tenant. */
export const listSuppliers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; includeInactive?: boolean }) =>
    z.object({ shopId: uuid, includeInactive: z.boolean().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: canManage, error: accessError } = await context.supabase.rpc(
      "can_manage_inventory" as never,
      { _shop_id: data.shopId } as never,
    );
    if (accessError || (canManage as boolean | null) !== true) throw new Error("forbidden");

    let q = context.supabase
      .from("suppliers")
      .select("id, name, contact_name, phone, email, document, notes, active, created_at")
      .eq("shop_id", data.shopId)
      .order("name", { ascending: true });
    if (!data.includeInactive) q = q.eq("active", true);
    const { data: rows, error } = await q;
    if (error) throw error;
    return { suppliers: rows ?? [] };
  });

/** Cria/atualiza fornecedor (desativação via active=false). */
export const upsertSupplier = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      shopId: string;
      id?: string;
      name: string;
      contactName?: string | null;
      phone?: string | null;
      email?: string | null;
      document?: string | null;
      notes?: string | null;
      active?: boolean;
    }) =>
      z
        .object({
          shopId: uuid,
          id: uuid.optional(),
          name: z.string().min(2).max(120),
          contactName: z.string().max(120).nullable().optional(),
          phone: z.string().max(30).nullable().optional(),
          email: z.string().max(160).nullable().optional(),
          document: z.string().max(30).nullable().optional(),
          notes: z.string().max(2000).nullable().optional(),
          active: z.boolean().optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: canManage, error: accessError } = await context.supabase.rpc(
      "can_manage_inventory" as never,
      { _shop_id: data.shopId } as never,
    );
    if (accessError || (canManage as boolean | null) !== true) throw new Error("forbidden");

    const base: {
      name: string;
      contact_name?: string | null;
      phone?: string | null;
      email?: string | null;
      document?: string | null;
      notes?: string | null;
      active?: boolean;
      updated_at: string;
    } = { name: data.name, updated_at: new Date().toISOString() };
    if (data.contactName !== undefined) base.contact_name = data.contactName;
    if (data.phone !== undefined) base.phone = data.phone;
    if (data.email !== undefined) base.email = data.email;
    if (data.document !== undefined) base.document = data.document;
    if (data.notes !== undefined) base.notes = data.notes;
    if (data.active !== undefined) base.active = data.active;

    if (data.id) {
      const { data: row, error } = await context.supabase
        .from("suppliers")
        .update(base)
        .eq("id", data.id)
        .eq("shop_id", data.shopId)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      if (!row) return { ok: false as const, code: "NOT_FOUND" };
      return { ok: true as const, code: "SUPPLIER_UPDATED", supplierId: data.id };
    }
    const { data: row, error } = await context.supabase
      .from("suppliers")
      .insert({ shop_id: data.shopId, ...base })
      .select("id")
      .single();
    if (error) throw error;
    return { ok: true as const, code: "SUPPLIER_CREATED", supplierId: row.id };
  });

/** Movimentação de estoque — transacional/auditada/idempotente (§28). */
export const recordStockMovement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      shopId: string;
      productId: string;
      kind: "in" | "out" | "adjust";
      quantity: number;
      idempotencyKey: string;
      reason?: string;
    }) =>
      z
        .object({
          shopId: uuid,
          productId: uuid,
          kind: z.enum(["in", "out", "adjust"]),
          quantity: z.number().min(-1_000_000).max(1_000_000),
          idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,120}$/),
          reason: z.string().max(500).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: canManage, error: accessError } = await context.supabase.rpc(
      "can_manage_inventory" as never,
      { _shop_id: data.shopId } as never,
    );
    if (accessError || (canManage as boolean | null) !== true) throw new Error("forbidden");

    // Autorização: produto precisa existir no tenant e ser visível ao membro (RLS).
    const { data: product, error: pErr } = await context.supabase
      .from("products")
      .select("id")
      .eq("id", data.productId)
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (pErr) throw pErr;
    if (!product) return { ok: false as const, code: "NOT_FOUND" };

    // Autoridade do banco: RPC SECURITY DEFINER (grant service_role) atualiza
    // balance sob lock e grava a movimentação auditada.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows, error } = await supabaseAdmin.rpc("record_stock_movement", {
      _shop_id: data.shopId,
      _product_id: data.productId,
      _kind: data.kind,
      _quantity: data.quantity,
      _idempotency_key: data.idempotencyKey,
      _reason: data.reason ?? undefined,
      _created_by: context.userId,
    });
    if (error) {
      const msg = error.message ?? "";
      if (msg.includes("insufficient_stock"))
        return { ok: false as const, code: "INSUFFICIENT_STOCK" };
      if (msg.includes("invalid_kind") || msg.includes("invalid_quantity"))
        return { ok: false as const, code: "INVALID_MOVEMENT" };
      if (msg.includes("no_stock_change")) return { ok: false as const, code: "NO_STOCK_CHANGE" };
      if (msg.includes("idempotency_key_reused"))
        return { ok: false as const, code: "IDEMPOTENCY_CONFLICT" };
      if (msg.includes("product_not_found")) return { ok: false as const, code: "NOT_FOUND" };
      throw error;
    }
    const row = Array.isArray(rows) ? rows[0] : rows;
    return {
      ok: true as const,
      code: row?.idempotent_hit ? "MOVEMENT_IDEMPOTENT" : "MOVEMENT_RECORDED",
      movementId: row?.movement_id ?? null,
      newBalance: Number(row?.new_balance ?? 0),
      idempotentHit: Boolean(row?.idempotent_hit),
    };
  });

/** Trilha auditada de movimentações (§28: audited). */
export const listStockMovements = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; productId?: string; limit?: number }) =>
    z
      .object({
        shopId: uuid,
        productId: uuid.optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: canManage, error: accessError } = await context.supabase.rpc(
      "can_manage_inventory" as never,
      { _shop_id: data.shopId } as never,
    );
    if (accessError || (canManage as boolean | null) !== true) throw new Error("forbidden");

    let q = context.supabase
      .from("stock_movements")
      .select("id, product_id, kind, quantity, reason, created_by, created_at")
      .eq("shop_id", data.shopId)
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 50);
    if (data.productId) q = q.eq("product_id", data.productId);
    const { data: rows, error } = await q;
    if (error) throw error;
    return { movements: rows ?? [] };
  });
