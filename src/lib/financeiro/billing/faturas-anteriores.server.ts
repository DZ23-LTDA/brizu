/**
 * As faturas de quem deixou de ser a dona: só as das assinaturas que a própria pessoa contratou, em lojas que já não
 * são dela. Lidas da Stripe na hora; o link do PDF não é guardado. O portal não serve aqui: nele ela poderia religar a
 * renovação. Nada do estabelecimento de hoje é devolvido.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { clientesMisturados } from "@/lib/financeiro/billing/cartao-e-faturas.server";
import type { FaturasAnteriores } from "@/lib/financeiro/billing/faturas-anteriores.functions";
import { createStripeClient, type StripeEnv } from "@/lib/financeiro/stripe.server";
import { logger } from "@/lib/infra/logger";

/** O máximo da Stripe por consulta. O que passar disso é avisado na tela e sai pelo suporte. */
const POR_ASSINATURA = 100;
const ASSINATURAS = 10;

export async function lerFaturasAnteriores(
  userId: string,
  ambiente: StripeEnv,
): Promise<FaturasAnteriores> {
  const vazio = { faturas: [], falhou: false, comOSuporte: false, incompleta: false };
  const { data, error } = await supabaseAdmin
    .from("stripe_subscriptions")
    .select("stripe_subscription_id, stripe_customer_id, shop_id")
    .eq("user_id", userId)
    .eq("environment", ambiente)
    .order("created_at", { ascending: false });
  if (error) throw new Error("COBRANCA_INDISPONIVEL", { cause: error });
  const minhas = (data ?? []).filter((a) => a.shop_id);
  if (minhas.length === 0) return vazio;

  const { data: aindaMinhas, error: erroLojas } = await supabaseAdmin
    .from("shops")
    .select("id")
    .eq("owner_id", userId)
    .in("id", [...new Set(minhas.map((a) => a.shop_id!))]);
  if (erroLojas) throw new Error("COBRANCA_INDISPONIVEL", { cause: erroLojas });
  const atuais = new Set((aindaMinhas ?? []).map((l) => l.id));
  const todas = minhas.filter((a) => !atuais.has(a.shop_id!));
  const antigas = todas.slice(0, ASSINATURAS);
  if (antigas.length === 0) return vazio;

  // cadastro que também é de outra pessoa: a fatura pode trazer o nome e o e-mail dela
  const misturados = await clientesMisturados(
    antigas.map((a) => a.stripe_customer_id),
    userId,
  );
  const abertas = antigas.filter((a) => !misturados.has(a.stripe_customer_id));
  const comOSuporte = abertas.length < antigas.length;
  try {
    const stripe = createStripeClient(ambiente);
    const listas = await Promise.all(
      abertas.map((a) =>
        stripe.invoices.list({
          subscription: a.stripe_subscription_id,
          status: "paid",
          limit: POR_ASSINATURA,
        }),
      ),
    );
    const faturas = listas
      .flatMap((l) => l.data)
      .filter((f) => f.amount_paid > 0)
      .sort((a, b) => b.created - a.created)
      .map((f) => ({
        id: f.id ?? String(f.created),
        quando: new Date(f.created * 1000).toISOString(),
        valorCentavos: f.amount_paid,
        pdf: f.invoice_pdf ?? null,
      }));
    const incompleta = todas.length > antigas.length || listas.some((l) => l.has_more);
    return { faturas, falhou: false, comOSuporte, incompleta };
  } catch (e) {
    const { code, type } = e as { code?: string; type?: string };
    logger.error("[cobranca-anterior] faturas não lidas na Stripe", { code, type });
    return { faturas: [], falhou: true, comOSuporte, incompleta: false };
  }
}
