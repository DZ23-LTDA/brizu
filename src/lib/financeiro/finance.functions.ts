import { logger } from "@/lib/infra/logger";
// FASE 5 — Financeiro Enterprise (caixa, fluxo, DRE, KPIs)
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { TypedSupabase } from "@/lib/plataforma/platform-auth.server";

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
  // falha técnica da checagem não é "sem permissão": a dona não pode ler que não
  // tem acesso por uma queda do banco (PLANO-BRIZU R26, mesmo padrão do 2.3k)
  if (error) {
    logger.error("[financeiro] checagem da dona falhou", {
      shop_id: shopId,
      motivo: error.message,
    });
    throw new Error("Não foi possível conferir o acesso ao financeiro agora. Tente de novo.");
  }
  if (isOwner !== true) {
    throw new Error("forbidden: financeiro é restrito ao dono da loja");
  }
}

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
