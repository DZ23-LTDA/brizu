// FASE 2 — Sofia executável: insights + criação/execução de ações
import { EM_ABERTO } from "@/lib/estados-agendamento";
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

function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 10) return null;
  return digits.length <= 11 ? `55${digits}` : digits;
}

/**
 * Insights agregados executáveis (substitui sofiaInsights legado).
 */
export const sofiaInsightsV2 = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const sb = context.supabase;
    const now = new Date();
    const next30 = new Date(now.getTime() + 30 * 86400000).toISOString();

    const [{ data: intel }, { data: futureAppts }] = await Promise.all([
      sb
        .from("client_intelligence")
        .select("segment, ltv, ticket_medio")
        .eq("shop_id", data.shopId),
      sb
        .from("appointments")
        .select("price, status, starts_at")
        .eq("shop_id", data.shopId)
        .gte("starts_at", now.toISOString())
        .lte("starts_at", next30)
        .in("status", [...EM_ABERTO]),
    ]);

    const seg: Record<string, number> = {};
    let totalLtv = 0;
    type IntelRow = { segment: string | null; ltv: number | null; ticket_medio: number | null };
    for (const r of (intel ?? []) as IntelRow[]) {
      const s = r.segment ?? "outros";
      seg[s] = (seg[s] ?? 0) + 1;
      totalLtv += Number(r.ltv ?? 0);
    }

    const forecastRevenue = (futureAppts ?? []).reduce((s, a) => s + Number(a.price ?? 0), 0);

    const ticketAvg =
      (intel ?? []).length > 0
        ? (intel ?? []).reduce((s, r) => s + Number(r.ticket_medio ?? 0), 0) / (intel ?? []).length
        : 0;

    return {
      segments: seg,
      totalLtv,
      ticketAvg,
      forecastRevenue,
      forecastAppointments: futureAppts?.length ?? 0,
      suggestions: [
        seg["dormente"] > 0 && {
          kind: "campaign_dormant" as const,
          title: `Reativar ${seg["dormente"]} dormentes`,
          description: `Disparar WhatsApp com 15% off para clientes sem visita há +60 dias.`,
        },
        seg["em_risco"] > 0 && {
          kind: "campaign_at_risk" as const,
          title: `${seg["em_risco"]} clientes em risco`,
          description: `Mensagem proativa de reagendamento com prioridade.`,
        },
        forecastRevenue === 0 && {
          kind: "campaign_low_occupancy" as const,
          title: "Agenda vazia próximos 30 dias",
          description: `Campanha aberta para todos os clientes ativos.`,
        },
      ].filter(Boolean),
    };
  });

const CreateActionSchema = z.object({
  shopId: z.string().uuid(),
  kind: z.enum([
    "campaign_dormant",
    "campaign_at_risk",
    "campaign_birthday",
    "campaign_low_occupancy",
    "custom",
  ]),
  title: z.string().min(3).max(120),
  message: z.string().min(5).max(1000),
});

export const sofiaCreateAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => CreateActionSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("sofia_actions")
      .insert({
        shop_id: data.shopId,
        kind: data.kind,
        title: data.title,
        payload: { message: data.message },
        created_by: context.userId,
      })
      .select("id")
      .single();
    if (error) throw error;
    return { id: row.id };
  });

export const sofiaListActions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("sofia_actions")
      .select("id, kind, title, payload, status, result, executed_at, created_at")
      .eq("shop_id", data.shopId)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw error;
    return rows ?? [];
  });

function segmentForKind(kind: string): string | null {
  if (kind === "campaign_dormant") return "dormente";
  if (kind === "campaign_at_risk") return "em_risco";
  if (kind === "campaign_birthday") return null;
  if (kind === "campaign_low_occupancy") return null;
  return null;
}

export const sofiaExecuteAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { actionId: string }) => z.object({ actionId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const admin = await loadAdmin();

    const { data: action, error } = await admin
      .from("sofia_actions")
      .select("id, shop_id, kind, title, payload, status")
      .eq("id", data.actionId)
      .single();
    if (error || !action) throw new Error("ação não encontrada");
    if (action.status !== "pending") throw new Error(`ação em status ${action.status}`);

    const { data: isOwner } = await context.supabase.rpc("is_shop_owner", {
      _shop_id: action.shop_id,
      _user_id: context.userId,
    });
    if (!isOwner) throw new Error("apenas owner/admin pode executar");

    await admin.from("sofia_actions").update({ status: "executing" }).eq("id", action.id);

    try {
      const payload = (action.payload ?? {}) as { message?: string };
      const message = payload.message ?? "";
      const seg = segmentForKind(action.kind);

      // pega telefones-alvo
      let q = admin
        .from("client_intelligence")
        .select("client_id, name, phone")
        .eq("shop_id", action.shop_id)
        .not("phone", "is", null);
      if (seg) q = q.eq("segment", seg);
      const { data: targets } = await q.limit(500);

      type Target = { client_id: string; name: string | null; phone: string | null };
      const hub = await loadHub();
      let sent = 0;
      let failed = 0;
      for (const t of (targets ?? []) as Target[]) {
        const phone = normalizePhone(t.phone);
        if (!phone) {
          failed++;
          continue;
        }
        const personalized = message.replaceAll("{nome}", t.name ?? "");
        try {
          await hub.sendText({
            to: phone,
            text: personalized,
            shopId: action.shop_id,
            externalId: `sofia:${action.id}:${t.client_id}`,
          });
          sent++;
        } catch {
          failed++;
        }
      }

      const result = { sent, failed, total: (targets ?? []).length };
      await admin
        .from("sofia_actions")
        .update({
          status: "succeeded",
          result,
          executed_at: new Date().toISOString(),
        })
        .eq("id", action.id);
      return { ok: true, ...result };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await admin
        .from("sofia_actions")
        .update({ status: "failed", result: { error: msg } })
        .eq("id", action.id);
      throw e;
    }
  });
