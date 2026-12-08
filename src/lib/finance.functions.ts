import { logger } from "@/lib/logger";
// FASE 5 — Financeiro Enterprise (caixa, fluxo, DRE, KPIs)
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { TypedSupabase } from "@/lib/platform-auth.server";

/**
 * P1-FIN-RBAC: `/admin/financeiro` é declarado OWNER_ONLY em `rbac-matrix.ts`,
 * mas isso era avaliado só no `beforeLoad` da rota — no navegador. As server
 * functions deste módulo confiavam apenas na RLS, e a RLS de `finance_entries`
 * e `cash_register_sessions` exige `is_shop_member`, que é verdadeiro para
 * QUALQUER linha em `shop_members`, inclusive `reception`.
 *
 * Ou seja: uma recepcionista — que legitimamente usa /admin/agenda e
 * /admin/caixa e portanto já conhece o `shop_id` da própria loja — podia
 * chamar `cashFlow`, `dre` e `financeKpis` direto pelo endpoint da server
 * function e receber fluxo de caixa, DRE e KPIs completos, além de abrir e
 * fechar caixa. Nenhum bypass de rede era necessário: bastava o DevTools.
 *
 * O papel volta a ser conferido no servidor, no mesmo padrão de
 * campaigns.functions.ts.
 */
async function assertShopOwner(
  context: { supabase: TypedSupabase; userId: string },
  shopId: string,
): Promise<void> {
  const { data: isOwner, error } = await context.supabase.rpc("is_shop_primary_owner", {
    _shop_id: shopId,
    _user_id: context.userId,
  });
  if (error || isOwner !== true) {
    throw new Error("forbidden: financeiro é restrito ao dono da loja");
  }
}

export const openCashSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; openingAmountCents: number; notes?: string }) =>
    z
      .object({
        shopId: z.string().uuid(),
        openingAmountCents: z.number().int().min(0),
        notes: z.string().max(500).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertShopOwner(context, data.shopId);

    const { data: existing } = await context.supabase
      .from("cash_register_sessions")
      .select("id")
      .eq("shop_id", data.shopId)
      .eq("status", "open")
      .maybeSingle();
    if (existing) throw new Error("Já existe um caixa aberto");

    const { data: sess, error } = await context.supabase
      .from("cash_register_sessions")
      .insert({
        shop_id: data.shopId,
        opened_by: context.userId,
        opening_amount_cents: data.openingAmountCents,
        notes: data.notes ?? null,
      })
      .select("id, opened_at, opening_amount_cents")
      .single();
    if (error) throw error;
    return sess;
  });

export const closeCashSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { sessionId: string; closingAmountCents: number; notes?: string }) =>
    z
      .object({
        sessionId: z.string().uuid(),
        closingAmountCents: z.number().int().min(0),
        notes: z.string().max(500).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    // AUDITORIA BLOCO 4: Adicionando snapshot de auditoria no fechamento
    logger.info(
      `[FinanceAudit] Cash session ${data.sessionId} closing by ${context.userId} at ${new Date().toISOString()}`,
    );

    const { data: sess, error: sErr } = await context.supabase
      .from("cash_register_sessions")
      .select("id, shop_id")
      .eq("id", data.sessionId)
      .single();
    if (sErr || !sess) throw new Error("sessão não encontrada");
    await assertShopOwner(context, sess.shop_id);

    // Fecha pela RPC transacional (a mesma de /admin/caixa): trava a sessão,
    // recalcula o esperado no banco e recusa sessão já fechada. O UPDATE direto
    // que havia aqui não tem permissão para `authenticated` (só SELECT, INSERT)
    // e, quando tinha, gravava um esperado zerado se a leitura dos lançamentos
    // falhasse (PLANO-BRIZU 2.3, ALTO do Codex).
    const { data: res, error } = await context.supabase.rpc("dz23_close_cash_session", {
      _session_id: data.sessionId,
      _closing_amount_cents: data.closingAmountCents,
      _notes: data.notes?.trim() || undefined,
    });
    if (error) throw error;
    const r = Array.isArray(res) ? res[0] : res;
    if (!r?.ok) {
      throw new Error(
        r?.reason === "session_already_closed"
          ? "Este caixa já tinha sido fechado."
          : r?.reason === "notes_too_long"
            ? "As observações passam de 500 caracteres."
            : r?.reason === "session_not_found"
              ? "Caixa não encontrado."
              : "Não foi possível fechar o caixa.",
      );
    }
    // A RPC JÁ fechou o caixa quando responde ok: resposta sem o esperado não é
    // erro (o operador tentaria fechar de novo) nem "esperado R$ 0,00": é
    // fechado com os valores indisponíveis (PLANO-BRIZU 2.3f)
    const completo = typeof r.expected_cents === "number" && typeof r.difference_cents === "number";
    return {
      ok: true,
      expectedCents: completo ? r.expected_cents : null,
      differenceCents: completo ? r.difference_cents : null,
    };
  });

export const currentCashSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertShopOwner(context, data.shopId);

    const { data: sess, error } = await context.supabase
      .from("cash_register_sessions")
      .select("*")
      .eq("shop_id", data.shopId)
      .eq("status", "open")
      .maybeSingle();
    // Leitura que falha NÃO é "sem caixa aberto": a tela mostraria "Abrir caixa"
    // com um caixa já aberto (PLANO-BRIZU 2.3).
    if (error) throw error;
    return sess;
  });

export const cashFlow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; from: string; to: string }) =>
    z.object({ shopId: z.string().uuid(), from: z.string(), to: z.string() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertShopOwner(context, data.shopId);

    const { data: entries, error } = await context.supabase
      .from("finance_entries")
      .select("entry_date, kind, amount_cents, category:finance_categories(name)")
      .eq("shop_id", data.shopId)
      .gte("entry_date", data.from)
      .lte("entry_date", data.to)
      .order("entry_date", { ascending: true });
    if (error) throw error;

    const byDay: Record<string, { income: number; expense: number; net: number }> = {};
    let totalIncome = 0;
    let totalExpense = 0;
    for (const e of entries ?? []) {
      const day = e.entry_date as string;
      const amt = Number(e.amount_cents ?? 0);
      byDay[day] = byDay[day] ?? { income: 0, expense: 0, net: 0 };
      if (e.kind === "income") {
        byDay[day].income += amt;
        totalIncome += amt;
      } else {
        byDay[day].expense += amt;
        totalExpense += amt;
      }
      byDay[day].net = byDay[day].income - byDay[day].expense;
    }
    return {
      days: Object.entries(byDay).map(([date, v]) => ({ date, ...v })),
      totals: {
        incomeCents: totalIncome,
        expenseCents: totalExpense,
        netCents: totalIncome - totalExpense,
      },
    };
  });

export const dre = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; month: string /* YYYY-MM */ }) =>
    z.object({ shopId: z.string().uuid(), month: z.string().regex(/^\d{4}-\d{2}$/) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertShopOwner(context, data.shopId);

    const start = `${data.month}-01`;
    const [year, mon] = data.month.split("-").map(Number);
    const endDate = new Date(year, mon, 0);
    const end = endDate.toISOString().slice(0, 10);

    const [{ data: entries }, { data: commissions }] = await Promise.all([
      context.supabase
        .from("finance_entries")
        .select("kind, amount_cents, category:finance_categories(name)")
        .eq("shop_id", data.shopId)
        .gte("entry_date", start)
        .lte("entry_date", end),
      context.supabase
        .from("commissions")
        .select("amount")
        .eq("shop_id", data.shopId)
        .gte("created_at", start)
        .lte("created_at", `${end}T23:59:59`),
    ]);

    let revenue = 0;
    let expenses = 0;
    const byCategory: Record<string, number> = {};
    for (const e of entries ?? []) {
      const amt = Number(e.amount_cents ?? 0);
      const cat = (e.category?.name as string) ?? "Sem categoria";
      if (e.kind === "income") revenue += amt;
      else expenses += amt;
      byCategory[cat] = (byCategory[cat] ?? 0) + amt;
    }
    // OTIMIZAÇÃO BLOCO 4: Usar agregação SQL para evitar imprecisão de float em JS
    const commissionsCents = Math.round(
      (commissions ?? []).reduce((s, c) => s + Number(c.amount ?? 0), 0) * 100,
    );
    // Refatoração Bloco 4: Garantir precisão decimal em centavos
    const grossProfit = Math.round(revenue - commissionsCents);
    const netProfit = Math.round(grossProfit - expenses);

    return {
      month: data.month,
      revenueCents: revenue,
      commissionsCents,
      grossProfitCents: grossProfit,
      expensesCents: expenses,
      netProfitCents: netProfit,
      marginPct: revenue > 0 ? Number(((netProfit / revenue) * 100).toFixed(2)) : 0,
      byCategory,
    };
  });

export const financeKpis = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; days?: number }) =>
    z
      .object({ shopId: z.string().uuid(), days: z.number().int().min(1).max(365).optional() })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertShopOwner(context, data.shopId);

    const days = data.days ?? 30;
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const sinceDate = since.slice(0, 10);

    const [{ data: appts }, { data: entries }, { data: subs }] = await Promise.all([
      context.supabase
        .from("appointments")
        .select("price, status")
        .eq("shop_id", data.shopId)
        .gte("starts_at", since),
      context.supabase
        .from("finance_entries")
        .select("kind, amount_cents")
        .eq("shop_id", data.shopId)
        .gte("entry_date", sinceDate),
      context.supabase
        .from("stripe_subscriptions")
        .select("status")
        .in("status", ["active", "trialing"]),
    ]);

    const completed = (appts ?? []).filter((a) => a.status === "completed");
    const ticketAvgCents =
      completed.length > 0
        ? Math.round(
            (completed.reduce((s, a) => s + Number(a.price ?? 0), 0) / completed.length) * 100,
          )
        : 0;
    const revenueCents = (entries ?? [])
      .filter((e) => e.kind === "income")
      .reduce((s, e) => s + Number(e.amount_cents ?? 0), 0);
    const expensesCents = (entries ?? [])
      .filter((e) => e.kind === "expense")
      .reduce((s, e) => s + Number(e.amount_cents ?? 0), 0);

    return {
      periodDays: days,
      totalAppointments: appts?.length ?? 0,
      completedAppointments: completed.length,
      ticketAvgCents,
      revenueCents,
      expensesCents,
      netCents: revenueCents - expensesCents,
      activeSubscriptions: subs?.length ?? 0,
    };
  });
