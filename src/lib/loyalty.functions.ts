// FASE 4 — Fidelidade (resgate de recompensas)
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function loadAdmin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

export const listRewards = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("loyalty_rewards")
      .select(
        "id, name, description, cost_points, cost_cashback_cents, kind, discount_pct, service_id, active",
      )
      .eq("shop_id", data.shopId)
      .eq("active", true)
      .order("cost_points", { ascending: true });
    if (error) throw error;
    return rows ?? [];
  });

export const getClientBalance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; clientId: string }) =>
    z.object({ shopId: z.string().uuid(), clientId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: row } = await context.supabase
      .from("loyalty_accounts")
      .select("points, cashback_cents")
      .eq("shop_id", data.shopId)
      .eq("client_id", data.clientId)
      .maybeSingle();
    return { points: row?.points ?? 0, cashbackCents: row?.cashback_cents ?? 0 };
  });

export const redeemReward = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      shopId: string;
      clientId: string;
      rewardId: string;
      appointmentId?: string;
      notes?: string;
    }) =>
      z
        .object({
          shopId: z.string().uuid(),
          clientId: z.string().uuid(),
          rewardId: z.string().uuid(),
          appointmentId: z.string().uuid().optional(),
          notes: z.string().max(500).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    // SECURITY: redeemReward uses supabaseAdmin (bypasses RLS) for the entire
    // flow, including a direct UPDATE on `appointments.price`. Without an
    // explicit membership check, any authenticated user could supply any
    // shopId/clientId/rewardId and drain rewards or mutate prices.
    // Gate every admin call behind a membership assertion.
    const { data: isMember, error: memberErr } = await context.supabase.rpc("is_shop_member", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (memberErr || isMember !== true) {
      throw new Error("forbidden: not a member of this shop");
    }

    const admin = await loadAdmin();

    // Defense in depth: confirm the target client actually belongs to this
    // shop — a malicious payload could otherwise reference a client from a
    // different shop the caller has no relationship with.
    const { data: clientRow } = await admin
      .from("clients")
      .select("id, shop_id")
      .eq("id", data.clientId)
      .maybeSingle();
    if (!clientRow || clientRow.shop_id !== data.shopId) {
      throw new Error("forbidden: client does not belong to this shop");
    }

    // Same for the appointment, when present.
    if (data.appointmentId) {
      const { data: aptRow } = await admin
        .from("appointments")
        .select("id, shop_id")
        .eq("id", data.appointmentId)
        .maybeSingle();
      if (!aptRow || aptRow.shop_id !== data.shopId) {
        throw new Error("forbidden: appointment does not belong to this shop");
      }
    }

    // 1ª camada (UX): pré-checagem amigável de saldo (não confiar SÓ nela)
    const { data: acc } = await admin
      .from("loyalty_accounts")
      .select("points, cashback_cents")
      .eq("shop_id", data.shopId)
      .eq("client_id", data.clientId)
      .maybeSingle();
    const { data: rewardPre } = await admin
      .from("loyalty_rewards")
      .select("cost_points, cost_cashback_cents, active, shop_id")
      .eq("id", data.rewardId)
      .maybeSingle();
    if (rewardPre) {
      if (!rewardPre.active) throw new Error("recompensa inativa");
      if (rewardPre.shop_id !== data.shopId) throw new Error("recompensa de outro shop");
      const points = acc?.points ?? 0;
      const cashback = acc?.cashback_cents ?? 0;
      if (points < (rewardPre.cost_points ?? 0))
        throw new Error(`saldo insuficiente: ${points} pts, necessário ${rewardPre.cost_points}`);
      if (cashback < (rewardPre.cost_cashback_cents ?? 0)) throw new Error(`cashback insuficiente`);
    }

    // 2ª camada (definitiva): RPC atômica — lock + checagem + débito + audit
    // numa única transação; CHECK constraints no banco impedem saldo negativo.
    const { data: rpcRows, error: rpcErr } = await admin.rpc("redeem_reward_safe", {
      p_shop_id: data.shopId,
      p_client_id: data.clientId,
      p_reward_id: data.rewardId,
      p_appointment_id: data.appointmentId ?? undefined,
      p_notes: data.notes ?? undefined,

      p_created_by: context.userId,
    });
    if (rpcErr) throw rpcErr;
    const r = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
    if (!r) throw new Error("falha ao registrar resgate");

    const redemptionId: string = r.o_redemption_id;
    const kind: string | null = r.o_kind;
    const discountPct: number | null = r.o_discount_pct;
    const serviceId: string | null = r.o_service_id;
    const costCashbackCents: number = r.o_cost_cashback_cents ?? 0;

    // 3. aplica benefício no agendamento (fora da RPC pois envolve regras de UI/preço)
    let appliedValueCents = 0;
    if (data.appointmentId) {
      const { data: apt } = await admin
        .from("appointments")
        .select("id, price, service_id")
        .eq("id", data.appointmentId)
        .single();

      if (apt) {
        if (kind === "discount" && discountPct && apt.price) {
          const oldPrice = Number(apt.price);
          const newPrice = Number((oldPrice * (1 - Number(discountPct) / 100)).toFixed(2));
          appliedValueCents = Math.round((oldPrice - newPrice) * 100);
          await admin.from("appointments").update({ price: newPrice }).eq("id", apt.id);
        } else if (kind === "service" && serviceId) {
          appliedValueCents = Math.round(Number(apt.price ?? 0) * 100);
          await admin
            .from("appointments")
            .update({ service_id: serviceId, price: 0 })
            .eq("id", apt.id);
        }
      }
    } else if (kind === "cashback") {
      appliedValueCents = costCashbackCents;
    }

    if (appliedValueCents > 0) {
      await admin
        .from("loyalty_redemptions")
        .update({ applied_value_cents: appliedValueCents })
        .eq("id", redemptionId);
    }

    return { ok: true, redemptionId, appliedValueCents };
  });

export const listRedemptions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; limit?: number }) =>
    z.object({ shopId: z.string().uuid(), limit: z.number().int().max(200).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("loyalty_redemptions")
      .select(
        "id, points_spent, cashback_spent_cents, applied_value_cents, created_at, client:clients(name), reward:loyalty_rewards(name)",
      )
      .eq("shop_id", data.shopId)
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 50);
    if (error) throw error;
    return rows ?? [];
  });
