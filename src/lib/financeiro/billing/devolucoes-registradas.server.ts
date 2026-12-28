/**
 * As devoluções de mensalidade pedidas pela plataforma, como estão no banco, e o casamento delas com o que a Stripe devolveu.
 * A marca no estorno sozinha não vale: tem de existir a reserva, do mesmo pagamento e do mesmo valor.
 */
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Tables } from "@/integrations/supabase/types-helpers";

export type Devolucao = Tables<"brizu_devolucoes_do_plano">;
export const MARCA_DA_DEVOLUCAO = "brizu_devolucao_plano";

export const idDe = (x: string | { id: string } | null | undefined): string | null =>
  typeof x === "string" ? x : (x?.id ?? null);

export async function devolucoesDaAssinatura(assinatura: string): Promise<Devolucao[]> {
  const { data, error } = await supabaseAdmin
    .from("brizu_devolucoes_do_plano")
    .select("*")
    .eq("assinatura", assinatura)
    .order("created_at");
  if (error) throw new Error("devolucoes_indisponiveis");
  return data;
}

/** A reserva que pediu este estorno, ou nenhuma. */
export function reservaDoEstorno<
  T extends Pick<Devolucao, "id" | "pagamento" | "valor_cents" | "id_na_stripe">,
>(
  estorno: Pick<Stripe.Refund, "id" | "amount" | "payment_intent" | "metadata">,
  devolucoes: T[],
): T | undefined {
  return devolucoes.find(
    (d) =>
      d.valor_cents === estorno.amount &&
      d.pagamento === idDe(estorno.payment_intent) &&
      (d.id_na_stripe
        ? d.id_na_stripe === estorno.id
        : d.id === estorno.metadata?.[MARCA_DA_DEVOLUCAO]),
  );
}

export const estornoNaoSaiu = (e: Pick<Stripe.Refund, "status">) =>
  e.status === "failed" || e.status === "canceled";

/** Tudo o que voltou desta cobrança saiu por aqui? Então vale a escolha feita na tela, e não a regra do estorno total. */
export async function devolvidaSoPorAqui(
  stripe: Stripe,
  cobranca: string,
  devolucoes: Devolucao[],
): Promise<boolean> {
  if (devolucoes.length === 0) return false;
  for await (const e of stripe.refunds.list({ charge: cobranca, limit: 100 })) {
    if (!estornoNaoSaiu(e) && !reservaDoEstorno(e, devolucoes)) return false;
  }
  return true;
}
