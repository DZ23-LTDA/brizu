import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

// ============================================================
// Services Core (§20) — UMA única fonte de verdade comercial.
// Verticais (Hair/Nails/Eye/Aesthetics) NÃO criam catálogos paralelos;
// reutilizam `services` + professional_services.
// Desativação preserva histórico: hard-delete não é exposto.
// ============================================================

const uuid = z.string().uuid();

const serviceFields = z.object({
  name: z.string().trim().min(2).max(120),
  category: z.string().trim().max(80).optional(),
  price: z.number().min(0).max(1_000_000),
  durationMinutes: z.number().int().min(5).max(1440),
  bufferMinutes: z.number().int().min(0).max(480).optional(),
  commissionPct: z.number().min(0).max(100).optional(),
  publicVisible: z.boolean().optional(),
});

export const listServicesCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; includeInactive?: boolean; publicOnly?: boolean }) =>
    z
      .object({
        shopId: uuid,
        includeInactive: z.boolean().optional(),
        publicOnly: z.boolean().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("services")
      .select(
        "id, name, category, price, duration_minutes, buffer_minutes, commission_pct, active, public_visible, created_at",
      )
      .eq("shop_id", data.shopId)
      .order("name", { ascending: true });
    if (!data.includeInactive) q = q.eq("active", true);
    if (data.publicOnly) q = q.eq("public_visible", true);
    const { data: rows, error } = await q;
    if (error) throw error;
    return rows ?? [];
  });

export const createServiceCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string } & z.infer<typeof serviceFields>) =>
    serviceFields.extend({ shopId: uuid }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("services")
      .insert({
        shop_id: data.shopId,
        name: data.name,
        category: data.category ?? null,
        price: data.price,
        duration_minutes: data.durationMinutes,
        buffer_minutes: data.bufferMinutes ?? 0,
        commission_pct: data.commissionPct ?? 0,
        public_visible: data.publicVisible ?? true,
        active: true,
      })
      .select("id, name, category, price, duration_minutes, buffer_minutes, active, public_visible")
      .single();
    if (error) throw error;
    return row;
  });

export const updateServiceCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: { id: string } & Partial<z.infer<typeof serviceFields>> & { active?: boolean }) =>
      serviceFields.partial().extend({ id: uuid, active: z.boolean().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const patch: {
      updated_at: string;
      name?: string;
      category?: string;
      price?: number;
      duration_minutes?: number;
      buffer_minutes?: number;
      commission_pct?: number;
      public_visible?: boolean;
      active?: boolean;
    } = { updated_at: new Date().toISOString() };
    if (data.name !== undefined) patch.name = data.name;
    if (data.category !== undefined) patch.category = data.category;
    if (data.price !== undefined) patch.price = data.price;
    if (data.durationMinutes !== undefined) patch.duration_minutes = data.durationMinutes;
    if (data.bufferMinutes !== undefined) patch.buffer_minutes = data.bufferMinutes;
    if (data.commissionPct !== undefined) patch.commission_pct = data.commissionPct;
    if (data.publicVisible !== undefined) patch.public_visible = data.publicVisible;
    if (data.active !== undefined) patch.active = data.active;
    const { data: row, error } = await context.supabase
      .from("services")
      .update(patch)
      .eq("id", data.id)
      .select("id, name, category, price, duration_minutes, buffer_minutes, active, public_visible")
      .single();
    if (error) throw error;
    return row;
  });

/** Ativa/desativa sem apagar histórico (appointments antigos seguem referenciando). */
export const setServiceActiveCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string; active: boolean }) =>
    z.object({ id: uuid, active: z.boolean() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("services")
      .update({ active: data.active, updated_at: new Date().toISOString() })
      .eq("id", data.id);
    if (error) throw error;
    return { ok: true as const, id: data.id, active: data.active };
  });
