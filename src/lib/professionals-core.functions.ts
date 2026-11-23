import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

// ============================================================
// Professionals Core (§8) — server authority.
// Professional ≠ User: user_id é opcional e NUNCA cria conta.
// Hard-delete NÃO é exposto: desativação preserva histórico (§8).
// RBAC: RLS das tabelas (members read / owner write) + validação server-side.
// ============================================================

const uuid = z.string().uuid();
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "invalid_time");
const dateIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "invalid_date");

const professionalBase = z.object({
  name: z.string().trim().min(2).max(120),
  specialty: z.string().trim().max(120).optional(),
  photoUrl: z.string().url().max(2000).optional(),
  commissionPct: z.number().min(0).max(100).optional(),
});

// ---------------- CRUD ----------------

export const listProfessionalsCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; includeInactive?: boolean }) =>
    z.object({ shopId: uuid, includeInactive: z.boolean().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("professionals")
      .select("id, name, specialty, photo_url, commission_pct, active, user_id, created_at")
      .eq("shop_id", data.shopId)
      .order("name", { ascending: true });
    if (!data.includeInactive) q = q.eq("active", true);
    const { data: rows, error } = await q;
    if (error) throw error;
    return rows ?? [];
  });

export const createProfessionalCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      shopId: string;
      name: string;
      specialty?: string;
      photoUrl?: string;
      commissionPct?: number;
      userId?: string;
    }) => professionalBase.extend({ shopId: uuid, userId: uuid.optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    // §8: cadastrar profissional NÃO cria User; userId só vincula conta já existente.
    const { data: row, error } = await context.supabase
      .from("professionals")
      .insert({
        shop_id: data.shopId,
        name: data.name,
        specialty: data.specialty ?? null,
        photo_url: data.photoUrl ?? null,
        commission_pct: data.commissionPct ?? 0,
        user_id: data.userId ?? null,
      })
      .select("id, name, specialty, photo_url, commission_pct, active")
      .single();
    if (error) throw error;
    return row;
  });

export const updateProfessionalCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      id: string;
      name?: string;
      specialty?: string;
      photoUrl?: string;
      commissionPct?: number;
      active?: boolean;
    }) => professionalBase.partial().extend({ id: uuid, active: z.boolean().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const patch: {
      updated_at: string;
      name?: string;
      specialty?: string;
      photo_url?: string;
      commission_pct?: number;
      active?: boolean;
    } = { updated_at: new Date().toISOString() };
    if (data.name !== undefined) patch.name = data.name;
    if (data.specialty !== undefined) patch.specialty = data.specialty;
    if (data.photoUrl !== undefined) patch.photo_url = data.photoUrl;
    if (data.commissionPct !== undefined) patch.commission_pct = data.commissionPct;
    if (data.active !== undefined) patch.active = data.active;
    const { data: row, error } = await context.supabase
      .from("professionals")
      .update(patch)
      .eq("id", data.id)
      .select("id, name, specialty, photo_url, commission_pct, active")
      .single();
    if (error) throw error;
    return row;
  });

/** Desativa preservando todo o histórico (appointments, agenda, financeiro). */
export const deactivateProfessionalCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("professionals")
      .update({ active: false, updated_at: new Date().toISOString() })
      .eq("id", data.id);
    if (error) throw error;
    return { ok: true as const, deactivated: data.id };
  });

// ---------------- Service assignment ----------------

/** Sincroniza a lista de serviços do profissional (autoridade servidor). */
export const syncProfessionalServices = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { professionalId: string; shopId: string; serviceIds: string[] }) =>
    z.object({ professionalId: uuid, shopId: uuid, serviceIds: z.array(uuid).max(200) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    // Serviços precisam existir e pertencer à MESMA loja (defesa em profundidade;
    // o trigger check_professional_service_same_shop é o backstop no banco).
    if (data.serviceIds.length > 0) {
      const { data: services, error: svcErr } = await context.supabase
        .from("services")
        .select("id")
        .eq("shop_id", data.shopId)
        .in("id", data.serviceIds);
      if (svcErr) throw svcErr;
      if ((services ?? []).length !== new Set(data.serviceIds).size) {
        throw new Error("service_not_in_shop");
      }
    }
    const { data: current, error: curErr } = await context.supabase
      .from("professional_services")
      .select("service_id")
      .eq("professional_id", data.professionalId);
    if (curErr) throw curErr;
    const currentIds = new Set((current ?? []).map((r) => r.service_id));
    const wanted = new Set(data.serviceIds);
    const toRemove = [...currentIds].filter((id) => !wanted.has(id));
    const toAdd = [...wanted].filter((id) => !currentIds.has(id));
    if (toRemove.length > 0) {
      const { error } = await context.supabase
        .from("professional_services")
        .delete()
        .eq("professional_id", data.professionalId)
        .in("service_id", toRemove);
      if (error) throw error;
    }
    if (toAdd.length > 0) {
      const { error } = await context.supabase.from("professional_services").insert(
        toAdd.map((serviceId) => ({
          professional_id: data.professionalId,
          service_id: serviceId,
          shop_id: data.shopId,
        })),
      );
      if (error) throw error;
    }
    return { ok: true as const, added: toAdd.length, removed: toRemove.length };
  });

export const listProfessionalServices = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { professionalId: string }) => z.object({ professionalId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("professional_services")
      .select("service_id, created_at, service:services(id, name, price, duration_minutes, active)")
      .eq("professional_id", data.professionalId);
    if (error) throw error;
    return rows ?? [];
  });

// ---------------- Regular schedule ----------------

export const upsertRegularScheduleEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      professionalId: string;
      shopId: string;
      weekday: number;
      startTime: string;
      endTime: string;
    }) =>
      z
        .object({
          professionalId: uuid,
          shopId: uuid,
          weekday: z.number().int().min(0).max(6),
          startTime: hhmm,
          endTime: hhmm,
        })
        .refine((v) => v.endTime > v.startTime, { message: "end_before_start" })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("professional_regular_schedule").upsert(
      {
        professional_id: data.professionalId,
        shop_id: data.shopId,
        weekday: data.weekday,
        start_time: data.startTime,
        end_time: data.endTime,
      },
      { onConflict: "professional_id,weekday" },
    );
    if (error) throw error;
    return { ok: true as const };
  });

export const listRegularSchedule = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { professionalId: string }) => z.object({ professionalId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("professional_regular_schedule")
      .select("id, weekday, start_time, end_time")
      .eq("professional_id", data.professionalId)
      .order("weekday", { ascending: true });
    if (error) throw error;
    return rows ?? [];
  });

export const removeRegularScheduleEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("professional_regular_schedule")
      .delete()
      .eq("id", data.id);
    if (error) throw error;
    return { ok: true as const };
  });

// ---------------- Schedule exceptions ----------------

export const addScheduleException = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      professionalId: string;
      shopId: string;
      exceptionDate: string;
      exceptionType: "day_off" | "custom_hours";
      startTime?: string;
      endTime?: string;
      reason?: string;
    }) =>
      z
        .object({
          professionalId: uuid,
          shopId: uuid,
          exceptionDate: dateIso,
          exceptionType: z.enum(["day_off", "custom_hours"]),
          startTime: hhmm.optional(),
          endTime: hhmm.optional(),
          reason: z.string().trim().max(500).optional(),
        })
        .refine(
          (v) =>
            v.exceptionType === "day_off" || (v.startTime && v.endTime && v.endTime > v.startTime),
          { message: "custom_hours_requires_valid_window" },
        )
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("professional_schedule_exceptions")
      .insert({
        professional_id: data.professionalId,
        shop_id: data.shopId,
        exception_date: data.exceptionDate,
        exception_type: data.exceptionType,
        start_time: data.startTime ?? null,
        end_time: data.endTime ?? null,
        reason: data.reason ?? null,
      })
      .select("id, exception_date, exception_type")
      .single();
    if (error) throw error;
    return row;
  });

export const listScheduleExceptions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { professionalId: string; from?: string; to?: string }) =>
    z.object({ professionalId: uuid, from: dateIso.optional(), to: dateIso.optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("professional_schedule_exceptions")
      .select("id, exception_date, exception_type, start_time, end_time, reason")
      .eq("professional_id", data.professionalId)
      .order("exception_date", { ascending: true });
    if (data.from) q = q.gte("exception_date", data.from);
    if (data.to) q = q.lte("exception_date", data.to);
    const { data: rows, error } = await q;
    if (error) throw error;
    return rows ?? [];
  });

export const removeScheduleException = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("professional_schedule_exceptions")
      .delete()
      .eq("id", data.id);
    if (error) throw error;
    return { ok: true as const };
  });
