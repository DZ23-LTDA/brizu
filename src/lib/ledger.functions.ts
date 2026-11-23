import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";

// ============================================================
// Finance Plataforma (§30) + Audit Log (§46).
// Separação mandatória: financial_ledger_entries é a fonte contábil
// (append-only, imutável via trigger); payment_provider_events guarda
// eventos raw de providers — nunca confundir as duas camadas.
// Refunds passam pelo RPC transacional request_refund (refund + ledger
// + audit log em uma transação) — autoridade sempre no servidor.
// ============================================================

const uuid = z.string().uuid();
const ENTRY_TYPES = [
  "income",
  "expense",
  "refund",
  "settlement",
  "fee",
  "commission",
  "adjustment",
] as const;

/** Ledger do tenant (fonte da verdade contábil) — leitura por período. */
export const listLedgerEntries = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      shopId: string;
      entryType?: (typeof ENTRY_TYPES)[number];
      from?: string;
      to?: string;
      limit?: number;
    }) =>
      z
        .object({
          shopId: uuid,
          entryType: z.enum(ENTRY_TYPES).optional(),
          from: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          to: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          limit: z.number().int().min(1).max(500).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("financial_ledger_entries")
      .select(
        "id, entry_type, amount_cents, currency, source_table, source_id, description, recorded_by, created_at",
      )
      .eq("shop_id", data.shopId)
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 100);
    if (data.entryType) q = q.eq("entry_type", data.entryType);
    if (data.from) q = q.gte("created_at", `${data.from}T00:00:00`);
    if (data.to) q = q.lte("created_at", `${data.to}T23:59:59`);
    const { data: rows, error } = await q;
    if (error) throw error;
    return { entries: rows ?? [] };
  });

/** Registro de lançamento manual (append-only: não existe update/delete). */
export const recordLedgerEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      shopId: string;
      entryType: (typeof ENTRY_TYPES)[number];
      amountCents: number;
      description?: string;
    }) =>
      z
        .object({
          shopId: uuid,
          entryType: z.enum(ENTRY_TYPES),
          amountCents: z
            .number()
            .int()
            .min(-100_000_000)
            .max(100_000_000)
            .refine((v) => v !== 0),
          description: z.string().max(500).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    // Membership gate via RLS antes de qualquer escrita.
    const { data: shop, error: mErr } = await context.supabase
      .from("shops")
      .select("id")
      .eq("id", data.shopId)
      .maybeSingle();
    if (mErr) throw mErr;
    if (!shop) return { ok: false as const, code: "NOT_A_MEMBER" };

    const { data: row, error } = await context.supabase
      .from("financial_ledger_entries")
      .insert({
        shop_id: data.shopId,
        entry_type: data.entryType,
        amount_cents: data.amountCents,
        description: data.description ?? null,
        recorded_by: context.userId,
      })
      .select("id, created_at")
      .single();
    if (error) throw error;
    return {
      ok: true as const,
      code: "LEDGER_RECORDED",
      entryId: row.id,
      createdAt: row.created_at,
    };
  });

/** Solicitação de estorno: RPC transacional (refund + ledger + audit §46). */
export const requestRefund = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      shopId: string;
      appointmentId?: string;
      amountCents: number;
      reason?: string;
      provider?: string;
    }) =>
      z
        .object({
          shopId: uuid,
          appointmentId: uuid.optional(),
          amountCents: z.number().int().gt(0).max(100_000_000),
          reason: z.string().max(500).optional(),
          provider: z.string().min(1).max(40).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    // AUTORIZAÇÃO: estorno é FINANCEIRO -> restrito ao DONO (quest252 tornou
    // financeiro owner-only). O RPC request_refund roda como service_role e é
    // isento do guard da quest232, então a única defesa é aqui: sem esta checagem
    // um membro comum (recepção/gerente/profissional) emitiria estorno + lançamento
    // negativo no ledger + audit_log — exatamente os papéis que a quest252 exclui.
    const { data: isOwner, error: ownerErr } = await context.supabase.rpc("is_shop_primary_owner", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (ownerErr) throw ownerErr;
    if (isOwner !== true) return { ok: false as const, code: "FORBIDDEN" };

    // Integridade de tenant do agendamento (não é a autorização — essa é a de cima).
    if (data.appointmentId) {
      const { data: appt, error: aErr } = await context.supabase
        .from("appointments")
        .select("id")
        .eq("id", data.appointmentId)
        .eq("shop_id", data.shopId)
        .maybeSingle();
      if (aErr) throw aErr;
      if (!appt) return { ok: false as const, code: "APPOINTMENT_NOT_FOUND" };
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // supabase gen types marca parametros sem DEFAULT como nao-nulos, mas o
    // SQL de request_refund (quest225 §30) aceita NULL em _appointment_id/_reason.
    const refundArgs = {
      _shop_id: data.shopId,
      _appointment_id: data.appointmentId ?? null,
      _amount_cents: data.amountCents,
      _reason: data.reason ?? null,
      _provider: data.provider ?? "manual",
    } as Database["public"]["Functions"]["request_refund"]["Args"];
    const { data: refundId, error } = await supabaseAdmin.rpc("request_refund", refundArgs);
    if (error) {
      const msg = error.message ?? "";
      if (msg.includes("invalid_amount")) return { ok: false as const, code: "INVALID_AMOUNT" };
      if (msg.includes("appointment_not_found"))
        return { ok: false as const, code: "APPOINTMENT_NOT_FOUND" };
      if (msg.includes("appointment_tenant_mismatch"))
        return { ok: false as const, code: "TENANT_MISMATCH" };
      throw error;
    }
    return { ok: true as const, code: "REFUND_REQUESTED", refundId: refundId as string };
  });

/** Lista estornos solicitados/processados do tenant. */
export const listRefunds = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; status?: string; limit?: number }) =>
    z
      .object({
        shopId: uuid,
        status: z.enum(["requested", "processed", "failed"]).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("payment_refunds")
      .select(
        "id, appointment_id, provider, amount_cents, reason, status, requested_by, processed_at, created_at",
      )
      .eq("shop_id", data.shopId)
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 50);
    if (data.status) q = q.eq("status", data.status);
    const { data: rows, error } = await q;
    if (error) throw error;
    return { refunds: rows ?? [] };
  });

/** Liquidações de provider (bruto/taxa/líquido) — leitura do tenant. */
export const listSettlements = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; provider?: string; limit?: number }) =>
    z
      .object({
        shopId: uuid,
        provider: z.string().min(1).max(40).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("payment_settlements")
      .select(
        "id, provider, provider_reference, gross_cents, fee_cents, net_cents, settled_at, created_at",
      )
      .eq("shop_id", data.shopId)
      .order("settled_at", { ascending: false })
      .limit(data.limit ?? 50);
    if (data.provider) q = q.eq("provider", data.provider);
    const { data: rows, error } = await q;
    if (error) throw error;
    return { settlements: rows ?? [] };
  });

/** Eventos raw de provider de pagamento (camada separada do ledger §30). */
export const listProviderEvents = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; provider?: string; limit?: number }) =>
    z
      .object({
        shopId: uuid,
        provider: z.string().min(1).max(40).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("payment_provider_events")
      .select(
        "id, provider, event_id, event_type, received_at, processed_at, processing_status, processing_error",
      )
      .eq("shop_id", data.shopId)
      .order("received_at", { ascending: false })
      .limit(data.limit ?? 50);
    if (data.provider) q = q.eq("provider", data.provider);
    const { data: rows, error } = await q;
    if (error) throw error;
    return { events: rows ?? [] };
  });

/** Audit log do tenant (§46): append-only, sem escrita via API de usuário. */
export const listAuditLogs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; action?: string; limit?: number }) =>
    z
      .object({
        shopId: uuid,
        action: z.string().min(1).max(80).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("audit_logs")
      .select("id, actor_id, action, entity_type, entity_id, metadata, created_at")
      .eq("shop_id", data.shopId)
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 50);
    if (data.action) q = q.eq("action", data.action);
    const { data: rows, error } = await q;
    if (error) throw error;
    return { logs: rows ?? [] };
  });
