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

// ---------------------------------------------------------------------------
// Recompensas: a equipe só LÊ loyalty_rewards (authenticated tem só SELECT).
// Criar e editar o nível mínimo passam por aqui: confere no banco que quem pede
// é dona/admin/gerente DESTA loja (is_shop_manager, ligado ao usuário logado) e
// grava com o cliente administrativo, sempre filtrando a loja.
// ---------------------------------------------------------------------------

const NIVEL = z.enum(["bronze", "silver", "gold", "vip"]);

/** Recusa se a conferência no banco (is_shop_manager) não disse "sim". */
async function exigirGestaoDaLoja(
  conferencia: PromiseLike<{ data: unknown; error: unknown }>,
): Promise<void> {
  const { data: gestor, error } = await conferencia;
  if (error || gestor !== true) {
    throw new Error("Só a dona, o admin ou o gerente da loja mexem nas recompensas.");
  }
}
// Nova recompensa: a validação por TIPO é do servidor (o formulário é só
// conveniência). Desconto: % de 1 a 100. Serviço de brinde: um serviço ATIVO da
// MESMA loja. Produto: custo em pontos e/ou cashback (algum custo). Cashback: o
// valor em centavos que o cliente usa do saldo de cashback.
const BASE_DA_RECOMPENSA = {
  shopId: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).optional(),
  minTier: NIVEL,
  costPoints: z.number().int().min(0).max(1_000_000),
  // chave estável por intenção (gerada na tela): o retry devolve a já criada
  idempotencyKey: z.string().min(8).max(200).optional(),
};
const NOVA_RECOMPENSA = z
  .discriminatedUnion("kind", [
    z.object({
      ...BASE_DA_RECOMPENSA,
      kind: z.literal("discount"),
      discountPct: z.number().int().min(1).max(100),
    }),
    z.object({
      ...BASE_DA_RECOMPENSA,
      kind: z.literal("service"),
      serviceId: z.string().uuid(),
    }),
    z.object({
      ...BASE_DA_RECOMPENSA,
      kind: z.literal("product"),
      costCashbackCents: z.number().int().min(0).max(100_000_000).default(0),
    }),
    z.object({
      ...BASE_DA_RECOMPENSA,
      kind: z.literal("cashback"),
      costCashbackCents: z.number().int().min(1).max(100_000_000),
    }),
  ])
  .refine((r) => r.kind !== "product" || r.costPoints > 0 || r.costCashbackCents > 0, {
    message: "Produto precisa de um custo em pontos ou em cashback.",
  })
  // cashback é pago só com o saldo de cashback: nada de debitar pontos junto
  .refine((r) => r.kind !== "cashback" || r.costPoints === 0, {
    message: "Recompensa de cashback não cobra pontos.",
  })
  // desconto e brinde de serviço custam pontos: de graça seria resgate sem débito
  .refine((r) => (r.kind !== "discount" && r.kind !== "service") || r.costPoints >= 1, {
    message: "Desconto e serviço de brinde precisam custar pelo menos 1 ponto.",
  });

export type NovaRecompensa = z.input<typeof NOVA_RECOMPENSA>;

export const createLoyaltyReward = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: NovaRecompensa) => NOVA_RECOMPENSA.parse(d))
  .handler(async ({ data, context }) => {
    await exigirGestaoDaLoja(
      context.supabase.rpc("is_shop_manager", { _shop_id: data.shopId, _user_id: context.userId }),
    );
    const admin = await loadAdmin();

    const linha = {
      shop_id: data.shopId,
      name: data.name,
      description: data.description || null,
      min_tier: data.minTier,
      kind: data.kind,
      cost_points: data.costPoints,
      cost_cashback_cents:
        data.kind === "product" || data.kind === "cashback" ? data.costCashbackCents : 0,
      discount_pct: data.kind === "discount" ? data.discountPct : null,
      service_id: data.kind === "service" ? data.serviceId : null,
    };

    // Repetição da mesma intenção (resposta perdida, duplo clique, retry): a
    // recompensa já criada com esta chave nesta loja é devolvida; com conteúdo
    // diferente, a chave foi reaproveitada por engano e a criação é recusada.
    const replay = async (): Promise<{ ok: true; id: string; repetida: true } | null> => {
      if (!data.idempotencyKey) return null;
      const { data: existente, error: eErr } = await admin
        .from("loyalty_rewards")
        .select(
          "id, name, description, min_tier, kind, cost_points, cost_cashback_cents, discount_pct, service_id",
        )
        .eq("shop_id", data.shopId)
        .eq("idempotency_key", data.idempotencyKey)
        .maybeSingle();
      if (eErr) throw new Error(eErr.message);
      if (!existente) return null;
      // só os campos que NÃO mudam depois de criada: o nível mínimo pode ser
      // editado depois (setRewardMinTier) e não faz do retry outra intenção
      const igual =
        existente.name === linha.name &&
        (existente.description ?? null) === linha.description &&
        existente.kind === linha.kind &&
        Number(existente.cost_points) === linha.cost_points &&
        Number(existente.cost_cashback_cents) === linha.cost_cashback_cents &&
        (existente.discount_pct === null ? null : Number(existente.discount_pct)) ===
          linha.discount_pct &&
        (existente.service_id ?? null) === linha.service_id;
      if (!igual) {
        throw new Error(
          "Esta criação já foi feita com outros dados. Recarregue a tela antes de criar de novo.",
        );
      }
      return { ok: true, id: existente.id as string, repetida: true };
    };

    const jaCriada = await replay();
    if (jaCriada) return jaCriada;

    if (data.kind === "service") {
      // o serviço do brinde tem de ser desta loja e estar ativo
      const { data: servico, error: sErr } = await admin
        .from("services")
        .select("id")
        .eq("id", data.serviceId)
        .eq("shop_id", data.shopId)
        .eq("active", true)
        .maybeSingle();
      if (sErr) throw new Error(sErr.message);
      if (!servico) throw new Error("Escolha um serviço ativo desta loja para o brinde.");
    }

    const { data: row, error } = await admin
      .from("loyalty_rewards")
      .insert({ ...linha, idempotency_key: data.idempotencyKey ?? null })
      .select("id")
      .single();
    if (error) {
      // corrida com outra tentativa da MESMA intenção: o índice único
      // (shop_id, idempotency_key) barrou a 2ª; devolve a que ganhou
      if (error.code === "23505") {
        const vencedora = await replay();
        if (vencedora) return vencedora;
      }
      throw new Error(error.message);
    }
    return { ok: true, id: row.id as string, repetida: false };
  });
/** Muda o nível mínimo de uma recompensa DESTA loja. */
export const setRewardMinTier = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; rewardId: string; minTier: string }) =>
    z.object({ shopId: z.string().uuid(), rewardId: z.string().uuid(), minTier: NIVEL }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await exigirGestaoDaLoja(
      context.supabase.rpc("is_shop_manager", { _shop_id: data.shopId, _user_id: context.userId }),
    );
    const admin = await loadAdmin();
    const { data: rows, error } = await admin
      .from("loyalty_rewards")
      .update({ min_tier: data.minTier })
      .eq("id", data.rewardId)
      .eq("shop_id", data.shopId)
      .select("id");
    if (error) throw new Error(error.message);
    if (!rows?.length) throw new Error("Recompensa não encontrada nesta loja.");
    return { ok: true };
  });
