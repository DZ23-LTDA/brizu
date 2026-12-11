import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

// ============================================================
// Customer Core (§21) — ÚNICO: tabela `clients`.
// Dedup garantido pelo único (loja, telefone na forma canônica) e pelo
// gatilho que grava a forma canônica (F23, migração 20261124002390).
// Histórico (appointments/financeiro) é agregado, nunca duplicado.
// ============================================================

const uuid = z.string().uuid();

export const getCustomerCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { id: string }) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("clients")
      .select(
        "id, shop_id, name, phone, email, birthday, notes, loyalty_points, cashback_balance, reliability_score, total_completed, total_no_shows, total_canceled, preferred_professional_id, created_at",
      )
      .eq("id", data.id)
      .single();
    if (error) throw error;
    return row;
  });

/** Histórico unificado: appointments + relação financeira agregada (§21). */
export const getCustomerHistoryCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { customerId: string; limit?: number }) =>
    z.object({ customerId: uuid, limit: z.number().int().min(1).max(200).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: customer, error: cErr } = await context.supabase
      .from("clients")
      .select(
        "id, loyalty_points, cashback_balance, total_completed, total_no_shows, total_canceled",
      )
      .eq("id", data.customerId)
      .single();
    if (cErr) throw cErr;
    const { data: appointments, error: aErr } = await context.supabase
      .from("appointments")
      .select(
        "id, starts_at, ends_at, status, price, service:services(name, duration_minutes), professional:professionals(name)",
      )
      .eq("client_id", data.customerId)
      .order("starts_at", { ascending: false })
      .limit(data.limit ?? 50);
    if (aErr) throw aErr;
    return {
      customer,
      appointments: appointments ?? [],
      totals: {
        completed: customer.total_completed,
        noShows: customer.total_no_shows,
        canceled: customer.total_canceled,
        loyaltyPoints: customer.loyalty_points,
        cashbackBalance: customer.cashback_balance,
      },
    };
  });

/** Atualização parcial (notas, aniversário, preferências). */
export const updateCustomerCore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      id: string;
      name?: string;
      email?: string;
      birthday?: string;
      notes?: string;
      preferredProfessionalId?: string | null;
    }) =>
      z
        .object({
          id: uuid,
          name: z.string().trim().min(2).max(120).optional(),
          email: z.string().email().max(200).optional(),
          birthday: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          notes: z.string().trim().max(2000).optional(),
          preferredProfessionalId: uuid.nullable().optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const patch: {
      updated_at: string;
      name?: string;
      email?: string | null;
      birthday?: string | null;
      notes?: string | null;
      preferred_professional_id?: string | null;
    } = { updated_at: new Date().toISOString() };
    if (data.name !== undefined) patch.name = data.name;
    if (data.email !== undefined) patch.email = data.email || null;
    if (data.birthday !== undefined) patch.birthday = data.birthday;
    if (data.notes !== undefined) patch.notes = data.notes;
    if (data.preferredProfessionalId !== undefined)
      patch.preferred_professional_id = data.preferredProfessionalId;
    const { data: row, error } = await context.supabase
      .from("clients")
      .update(patch)
      .eq("id", data.id)
      .select("id, name, phone, email, birthday, notes, preferred_professional_id")
      .single();
    if (error) throw error;
    return row;
  });
