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
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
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
  .validator((d: { shopId: string; clientId: string }) =>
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
  .validator(
    (d: {
      shopId: string;
      clientId: string;
      rewardId: string;
      appointmentId?: string;
      notes?: string;
      idempotencyKey?: string;
    }) =>
      z
        .object({
          shopId: z.string().uuid(),
          clientId: z.string().uuid(),
          rewardId: z.string().uuid(),
          appointmentId: z.string().uuid().optional(),
          notes: z.string().max(500).optional(),
          // gerada pelo cliente por intenção de resgate: o retry com a mesma
          // chave devolve o resgate já feito (sem debitar de novo)
          idempotencyKey: z.string().min(8).max(200).optional(),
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

    // Sem pré-checagem de saldo/recompensa aqui: a RPC decide PRIMEIRO se é a
    // repetição de um resgate já feito (mesma chave / mesmo agendamento) e só
    // depois confere recompensa ativa, nível e saldo, com as mesmas mensagens.
    // Uma pré-checagem antes dela barrava o retry depois de o 1º resgate ter
    // consumido o saldo (resposta perdida): a dona nunca recuperava o resultado.

    // 2ª camada (definitiva): RPC atômica — lock + checagem + débito + audit
    // numa única transação; CHECK constraints no banco impedem saldo negativo.
    const argumentos = {
      p_shop_id: data.shopId,
      p_client_id: data.clientId,
      p_reward_id: data.rewardId,
      p_appointment_id: data.appointmentId ?? undefined,
      p_notes: data.notes ?? undefined,
      p_created_by: context.userId,
    };
    const { data: rpcRows, error: rpcErr } = await admin.rpc("redeem_reward_safe", {
      ...argumentos,
      p_idempotency_key: data.idempotencyKey ?? undefined,
    });
    // Deploy fora de ordem (código novo, banco ainda sem a migração 001800): a
    // RPC antiga não tem p_idempotency_key e o PostgREST responde PGRST202
    // (nenhuma função casa) SEM executar nada. Falha FECHADA: não repete sem a
    // chave, porque a RPC antiga não tem idempotência e um retry da tela poderia
    // debitar duas vezes. A ordem do deploy é migração antes do código.
    if (rpcErr?.code === "PGRST202") {
      throw new Error(
        "O resgate depende de uma atualização do banco que ainda não foi aplicada. Tente de novo em alguns minutos.",
      );
    }
    if (rpcErr) throw rpcErr;
    const r = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
    if (!r) throw new Error("falha ao registrar resgate");

    const redemptionId: string = r.o_redemption_id;
    // O benefício (desconto / serviço de brinde) JÁ foi aplicado no agendamento
    // pela RPC, na mesma transação do débito, e o valor aplicado já está no
    // resgate. Reaplicar aqui dava desconto em dobro (10% virava 19%) e
    // sobrescrevia o valor aplicado com o da 2ª aplicação.
    const appliedValueCents: number = r.o_applied_value_cents ?? 0;

    return { ok: true, redemptionId, appliedValueCents };
  });

export const listRedemptions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; limit?: number }) =>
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
