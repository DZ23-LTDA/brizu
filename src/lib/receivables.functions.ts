/**
 * Recebimentos de clientes — dados REAIS (server-authoritative).
 *
 * Substitui o `mockPayments` e os KPIs hardcoded que existiam em
 * `routes/_authenticated/admin/financeiro.recebimentos.tsx` (PRODUCTION_FAKE_DATA).
 *
 * Fonte de verdade: tabela `comandas` (ticket do cliente) + `clients` (nome).
 * Isolamento de tenant: RLS via token do usuário + verificação explícita de
 * associação em `shop_members` antes de qualquer leitura.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type ReceiptStatus = "PAID" | "PENDING" | "CANCELED";

export type CustomerReceipt = {
  id: string;
  customer: string | null;
  paymentMethod: string | null;
  amountCents: number;
  status: ReceiptStatus;
  date: string;
  itemsSummary: string | null;
};

export type CustomerReceiptsResult = {
  receipts: CustomerReceipt[];
  kpis: { todayCents: number; weekCents: number; monthCents: number };
  /** true quando a listagem foi truncada pelo limite. */
  truncated: boolean;
};

function comandaStatusToReceipt(status: string): ReceiptStatus {
  if (status === "closed") return "PAID";
  if (status === "canceled") return "CANCELED";
  return "PENDING";
}

/** Início do dia local (America/Sao_Paulo é o fuso operacional do produto). */
function startOfDayISO(offsetDays = 0): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - offsetDays);
  return d.toISOString();
}

function startOfMonthISO(): string {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1).toISOString();
}

export const listCustomerReceipts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; search?: string; limit?: number }) =>
    z
      .object({
        shopId: z.string().uuid(),
        search: z.string().trim().max(120).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<CustomerReceiptsResult> => {
    // Autorização explícita: nunca confiar apenas no shopId vindo do cliente.
    const { data: membership, error: mErr } = await context.supabase
      .from("shop_members")
      .select("shop_id")
      .eq("user_id", context.userId)
      .eq("shop_id", data.shopId)
      .limit(1)
      .maybeSingle();
    if (mErr) throw mErr;
    if (!membership) throw new Error("Sem acesso a esta loja");

    const limit = data.limit ?? 100;
    const monthStart = startOfMonthISO();

    const { data: rows, error } = await context.supabase
      .from("comandas")
      .select("id, status, total_cents, payment_method, opened_at, closed_at, clients(name)")
      .eq("shop_id", data.shopId)
      .gte("opened_at", startOfDayISO(90))
      .order("opened_at", { ascending: false })
      .limit(limit + 1);
    if (error) throw error;

    const all = rows ?? [];
    const truncated = all.length > limit;
    const page = truncated ? all.slice(0, limit) : all;

    const search = data.search?.toLocaleLowerCase("pt-BR");
    const receipts: CustomerReceipt[] = page
      .map((r) => {
        const client = r.clients as { name: string | null } | null;
        return {
          id: r.id,
          customer: client?.name ?? null,
          paymentMethod: r.payment_method ?? null,
          amountCents: Number(r.total_cents ?? 0),
          status: comandaStatusToReceipt(String(r.status)),
          date: (r.closed_at ?? r.opened_at) as string,
          itemsSummary: null,
        };
      })
      .filter((r) =>
        search
          ? (r.customer ?? "").toLocaleLowerCase("pt-BR").includes(search) ||
            (r.paymentMethod ?? "").toLocaleLowerCase("pt-BR").includes(search)
          : true,
      );

    // KPIs calculados sobre comandas efetivamente fechadas (receita realizada).
    const todayStart = startOfDayISO(0);
    const weekStart = startOfDayISO(6);
    const paid = all.filter((r) => String(r.status) === "closed" && r.closed_at);
    const sum = (since: string) =>
      paid
        .filter((r) => String(r.closed_at) >= since)
        .reduce((acc, r) => acc + Number(r.total_cents ?? 0), 0);

    return {
      receipts,
      kpis: { todayCents: sum(todayStart), weekCents: sum(weekStart), monthCents: sum(monthStart) },
      truncated,
    };
  });
