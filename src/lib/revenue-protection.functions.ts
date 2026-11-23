import { logger } from "@/lib/logger";
// Sprint 2 — Revenue Protection Engine
// Server functions for no-show charging, cancellation policy, and waiting list.
// Reuses existing infra: appointments, clients, services, shops,
// barber_no_show_events, barber_cancellation_policies, barber_waiting_list,
// and the DZ23 Connect WhatsApp hub (whatsapp-hub.server).

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function loadAdmin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

async function loadHub() {
  return await import("./whatsapp-hub.server");
}

function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 10) return null;
  return digits.length <= 11 ? `55${digits}` : digits;
}

function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// ---------------- Cancellation Policy ----------------

export const getCancellationPolicy = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: row } = await context.supabase
      .from("barber_cancellation_policies")
      .select("*")
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (row) return row;
    // create default if missing
    const { data: created, error } = await context.supabase
      .from("barber_cancellation_policies")
      .insert({ shop_id: data.shopId })
      .select("*")
      .single();
    if (error) throw error;
    return created;
  });

export const updateCancellationPolicy = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      shopId: string;
      freeWindowHours: number;
      partialWindowHours: number;
      partialPercent: number;
      noShowPercent: number;
      enabled: boolean;
    }) =>
      z
        .object({
          shopId: z.string().uuid(),
          freeWindowHours: z.number().int().min(0).max(720),
          partialWindowHours: z.number().int().min(0).max(720),
          partialPercent: z.number().int().min(0).max(100),
          noShowPercent: z.number().int().min(0).max(100),
          enabled: z.boolean(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("barber_cancellation_policies").upsert(
      {
        shop_id: data.shopId,
        free_window_hours: data.freeWindowHours,
        partial_window_hours: data.partialWindowHours,
        partial_percent: data.partialPercent,
        no_show_percent: data.noShowPercent,
        enabled: data.enabled,
      },
      { onConflict: "shop_id" },
    );
    if (error) throw error;
    return { ok: true };
  });

// ---------------- Apply policy on cancel / no-show ----------------

function chargePercentFor(
  hoursUntil: number,
  policy: {
    free_window_hours: number;
    partial_window_hours: number;
    partial_percent: number;
  },
): number {
  if (hoursUntil >= policy.free_window_hours) return 0;
  if (hoursUntil >= policy.partial_window_hours) return policy.partial_percent;
  return policy.partial_percent; // inside partial window
}

export const recordNoShow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { appointmentId: string; reason?: string }) =>
    z
      .object({
        appointmentId: z.string().uuid(),
        reason: z.string().max(500).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const admin = await loadAdmin();
    const { data: apt, error: aptErr } = await admin
      .from("appointments")
      .select("id, shop_id, client_id, professional_id, service_id, starts_at, price")
      .eq("id", data.appointmentId)
      .single();
    if (aptErr || !apt) throw new Error("appointment not found");

    // SECURITY: caller must be a member of the appointment's shop before any
    // admin write — otherwise any authenticated user could fabricate no-show
    // events and inflate any client's reliability counter.
    const { data: isMember } = await context.supabase.rpc("is_shop_member", {
      _shop_id: apt.shop_id,
      _user_id: context.userId,
    });
    if (!isMember) throw new Error("forbidden");

    /*
     * NO_SHOW_DOUBLE_CHARGE=0. Uma falta é um fato sobre um atendimento:
     * acontece uma vez. Sem esta checagem, marcar a mesma falta duas vezes
     * criava DOIS eventos cobráveis — e cada um pode virar uma cobrança no
     * cartão do cliente. O índice único no banco é a trava definitiva (dois
     * caixas clicando ao mesmo tempo também não passam); esta consulta existe
     * para devolver o evento que já existe em vez de um erro de constraint.
     */
    const { data: jaExiste } = await admin
      .from("barber_no_show_events")
      .select("id, charge_status")
      .eq("appointment_id", apt.id)
      .maybeSingle();
    if (jaExiste) {
      return {
        ok: true,
        eventId: jaExiste.id as string,
        chargeAmount: 0,
        chargePercent: 0,
        alreadyRegistered: true as const,
      };
    }

    const { data: policy } = await admin
      .from("barber_cancellation_policies")
      .select("no_show_percent, enabled")
      .eq("shop_id", apt.shop_id)
      .maybeSingle();

    const percent = policy?.enabled ? policy.no_show_percent : 0;
    const price = Number(apt.price ?? 0);
    const amount = Number(((price * percent) / 100).toFixed(2));

    const { data: evt, error: evtErr } = await admin
      .from("barber_no_show_events")
      .insert({
        shop_id: apt.shop_id,
        appointment_id: apt.id,
        client_id: apt.client_id,
        professional_id: apt.professional_id,
        service_id: apt.service_id,
        scheduled_at: apt.starts_at,
        service_value: price,
        charge_percent: percent,
        charge_amount: amount,
        // 'registered' = falta registrada, ainda não cobrada. 'not_charged'
        // não existe na CHECK: o INSERT era recusado com 23514 e a função
        // lançava — NENHUM evento de falta jamais foi registrado.
        charge_status: "registered",
        reason: data.reason ?? null,
      })
      .select("id")
      .single();
    if (evtErr) throw evtErr;

    // Increment client no-show counter (visual warning only — no automatic charge).
    if (apt.client_id) {
      const { data: cli } = await admin
        .from("clients")
        .select("total_no_shows")
        .eq("id", apt.client_id)
        .maybeSingle();
      const current = Number(cli?.total_no_shows ?? 0);
      // Contador visual, sem efeito em cobrança. Erro aqui não derruba o
      // registro da falta — mas some do log é como se nunca tivesse contado.
      const { error: cntErr } = await admin
        .from("clients")
        .update({ total_no_shows: current + 1 })
        .eq("id", apt.client_id);
      if (cntErr) {
        logger.warn("[revenue-protection] contador de faltas não atualizado", {
          clientId: apt.client_id,
          erro: cntErr.message,
        });
      }
    }

    return { ok: true, eventId: evt.id, chargeAmount: amount, chargePercent: percent };
  });

export const applyCancellationPolicy = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { appointmentId: string }) =>
    z.object({ appointmentId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const admin = await loadAdmin();
    const { data: apt, error } = await admin
      .from("appointments")
      .select("id, shop_id, starts_at, price")
      .eq("id", data.appointmentId)
      .single();
    if (error || !apt) throw new Error("appointment not found");

    // SECURITY: caller must be a member of the appointment's shop — without
    // this check any authenticated user could probe arbitrary appointment
    // prices and timestamps by UUID.
    const { data: isMember } = await context.supabase.rpc("is_shop_member", {
      _shop_id: apt.shop_id,
      _user_id: context.userId,
    });
    if (!isMember) throw new Error("forbidden");

    const { data: policy } = await admin
      .from("barber_cancellation_policies")
      .select("*")
      .eq("shop_id", apt.shop_id)
      .maybeSingle();

    if (!policy || !policy.enabled) {
      return { ok: true, percent: 0, amount: 0, tier: "free" as const };
    }

    const hoursUntil = (new Date(apt.starts_at).getTime() - Date.now()) / 3_600_000;
    const percent = chargePercentFor(hoursUntil, policy);
    const price = Number(apt.price ?? 0);
    const amount = Number(((price * percent) / 100).toFixed(2));

    const tier =
      hoursUntil >= policy.free_window_hours
        ? "free"
        : hoursUntil >= policy.partial_window_hours
          ? "partial"
          : "partial";

    return { ok: true, percent, amount, tier, hoursUntil: Math.round(hoursUntil) };
  });

// ---------------- Waiting List ----------------

export const listWaitingList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("barber_waiting_list")
      .select(
        "id, status, window_start, window_end, offered_at, notes, client:clients(name, phone), service:services(name), professional:professionals(name)",
      )
      .eq("shop_id", data.shopId)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw error;
    return rows ?? [];
  });

export const addToWaitingList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      shopId: string;
      clientId: string;
      serviceId?: string;
      professionalId?: string;
      windowStart: string;
      windowEnd: string;
      notes?: string;
    }) =>
      z
        .object({
          shopId: z.string().uuid(),
          clientId: z.string().uuid(),
          serviceId: z.string().uuid().optional(),
          professionalId: z.string().uuid().optional(),
          windowStart: z.string(),
          windowEnd: z.string(),
          notes: z.string().max(500).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("barber_waiting_list").insert({
      shop_id: data.shopId,
      client_id: data.clientId,
      service_id: data.serviceId ?? null,
      professional_id: data.professionalId ?? null,
      window_start: data.windowStart,
      window_end: data.windowEnd,
      notes: data.notes ?? null,
    });
    if (error) throw error;
    return { ok: true };
  });

// Called when a slot opens (cancellation). Offers it to matching candidates via WhatsApp.
export const offerSlotToWaitingList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      shopId: string;
      slotStart: string;
      slotEnd: string;
      serviceId?: string;
      professionalId?: string;
    }) =>
      z
        .object({
          shopId: z.string().uuid(),
          slotStart: z.string(),
          slotEnd: z.string(),
          serviceId: z.string().uuid().optional(),
          professionalId: z.string().uuid().optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    // SECURITY: only members of the target shop may trigger WhatsApp blasts
    // to that shop's waiting list. Without this gate any authenticated user
    // could burn the Evolution credits of any shop by guessing shop UUIDs.
    const { data: isMember } = await context.supabase.rpc("is_shop_member", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (!isMember) throw new Error("forbidden");

    const admin = await loadAdmin();
    let q = admin
      .from("barber_waiting_list")
      .select("id, client_id, clients(name, phone), services(name)")
      .eq("shop_id", data.shopId)
      .eq("status", "waiting")
      .lte("window_start", data.slotStart)
      .gte("window_end", data.slotEnd)
      .order("created_at", { ascending: true })
      .limit(5);
    if (data.serviceId) q = q.or(`service_id.eq.${data.serviceId},service_id.is.null`);
    if (data.professionalId)
      q = q.or(`professional_id.eq.${data.professionalId},professional_id.is.null`);

    const { data: candidates } = await q;
    if (!candidates || candidates.length === 0) return { offered: 0 };

    const hub = await loadHub();
    let offered = 0;
    for (const c of candidates) {
      const client = (c as unknown as { clients: { name: string; phone: string } | null }).clients;
      const service = (c as unknown as { services: { name: string } | null }).services;
      if (!client?.phone) continue;
      const phone = normalizePhone(client.phone);
      if (!phone) continue;
      const text = `Olá ${client.name}! Abriu uma vaga ${service?.name ? `para ${service.name} ` : ""}em ${fmtDateTime(data.slotStart)}. Responda SIM para confirmar.`;
      try {
        await hub.sendText({
          to: phone,
          text,
          shopId: data.shopId,
          externalId: `waitlist:${c.id}`,
        });
        await admin
          .from("barber_waiting_list")
          .update({ status: "offered", offered_at: new Date().toISOString() })
          .eq("id", c.id);
        offered++;
      } catch (e) {
        logger.warn("waitlist offer failed", e);
      }
    }
    return { offered };
  });

// ---------------- Dashboard metrics ----------------

export const revenueProtectionMetrics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; days?: number }) =>
    z
      .object({ shopId: z.string().uuid(), days: z.number().int().min(1).max(365).optional() })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const days = data.days ?? 30;
    const since = new Date(Date.now() - days * 86_400_000).toISOString();

    const [{ data: appts }, { data: events }] = await Promise.all([
      context.supabase
        .from("appointments")
        .select("status")
        .eq("shop_id", data.shopId)
        .gte("starts_at", since),
      context.supabase
        .from("barber_no_show_events")
        .select("charge_amount, charge_status")
        .eq("shop_id", data.shopId)
        .gte("created_at", since),
    ]);

    const total = appts?.length ?? 0;
    const noShows = appts?.filter((a) => a.status === "no_show").length ?? 0;
    const completed = appts?.filter((a) => a.status === "completed").length ?? 0;
    const noShowRate = total > 0 ? (noShows / total) * 100 : 0;
    const showRate = total > 0 ? (completed / total) * 100 : 0;
    const protectedRevenue = events?.reduce((s, e) => s + Number(e.charge_amount ?? 0), 0) ?? 0;
    const recoveredRevenue =
      events
        ?.filter((e) => e.charge_status === "paid")
        .reduce((s, e) => s + Number(e.charge_amount ?? 0), 0) ?? 0;

    return {
      total,
      noShows,
      completed,
      noShowRate: Number(noShowRate.toFixed(1)),
      showRate: Number(showRate.toFixed(1)),
      protectedRevenue,
      recoveredRevenue,
    };
  });
