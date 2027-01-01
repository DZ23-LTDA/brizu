/**
 * "Histórico Recente" de Minha Assinatura: as faturas das assinaturas que a própria pessoa contratou para esta
 * empresa, lidas da Stripe na hora. O cliente e a assinatura saem do banco pela conta conferida no servidor, nunca
 * de um id vindo da tela: o `shopId` só filtra dentro do que é da própria pessoa.
 */
import type Stripe from "stripe";
import { lerTudoPorId } from "@/lib/comum/leitura-paginada";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { clientesMisturados } from "@/lib/financeiro/billing/cartao-e-faturas.server";
import type {
  CobrancaDoPlano,
  CobrancasDoPlano,
  SituacaoDaCobranca,
} from "@/lib/financeiro/billing/cobrancas-do-plano.functions";
import { idDe } from "@/lib/financeiro/billing/devolucoes-registradas.server";
import { createStripeClient, type StripeEnv } from "@/lib/financeiro/stripe.server";

const MOSTRADAS = 5;

/** As mais novas que aparecem na tela: rascunhos e faturas de valor zero (teste grátis) não contam. */
async function faturasDaAssinatura(stripe: Stripe, assinatura: string): Promise<Stripe.Invoice[]> {
  const achadas: Stripe.Invoice[] = [];
  for await (const f of stripe.invoices.list({ subscription: assinatura, limit: 100 })) {
    if (f.status === "draft" || f.total <= 0) continue;
    achadas.push(f);
    if (achadas.length === MOSTRADAS) break;
  }
  return achadas;
}

async function pagamentoDaFatura(
  stripe: Stripe,
  fatura: string,
): Promise<Stripe.PaymentIntent | null> {
  const ids: string[] = [];
  for await (const p of stripe.invoicePayments.list({ invoice: fatura, limit: 10 })) {
    const pi = idDe(p.payment.payment_intent);
    if (pi) ids.push(pi);
  }
  const ultimo = ids[0];
  return ultimo ? stripe.paymentIntents.retrieve(ultimo, { expand: ["latest_charge"] }) : null;
}

async function situacaoDa(stripe: Stripe, f: Stripe.Invoice): Promise<SituacaoDaCobranca> {
  if (f.status === "void") return "cancelada";
  if (f.status === "uncollectible") return "recusada";
  const pi = await pagamentoDaFatura(stripe, f.id!);
  if (f.status === "open") return pi?.last_payment_error ? "recusada" : "em_aberto";
  const cobranca = typeof pi?.latest_charge === "object" ? pi.latest_charge : null;
  if (!cobranca || !cobranca.amount_refunded) return "paga";
  return cobranca.amount_refunded >= cobranca.amount_captured ? "devolvida" : "devolvida_em_parte";
}

export async function lerCobrancasDoPlano(
  shopId: string,
  userId: string,
  ambiente: StripeEnv,
): Promise<CobrancasDoPlano> {
  const { data, error } = await lerTudoPorId<{
    id: string;
    stripe_subscription_id: string;
    stripe_customer_id: string;
  }>(() =>
    supabaseAdmin
      .from("stripe_subscriptions")
      .select("id, stripe_subscription_id, stripe_customer_id")
      .eq("shop_id", shopId)
      .eq("user_id", userId)
      .eq("environment", ambiente),
  );
  if (error) throw new Error("COBRANCA_INDISPONIVEL", { cause: error });
  const minhas = data ?? [];

  if (minhas.length === 0) {
    const { data: dona, error: erroDona } = await supabaseAdmin.rpc("is_shop_primary_owner", {
      _shop_id: shopId,
      _user_id: userId,
    });
    if (erroDona) throw new Error("COBRANCA_INDISPONIVEL", { cause: erroDona });
    if (dona !== true) return { situacao: "so_quem_contratou" };
    const { data: alheias, error: erroAlheias } = await supabaseAdmin
      .from("stripe_subscriptions")
      .select("stripe_subscription_id")
      .eq("shop_id", shopId)
      .eq("environment", ambiente)
      .limit(1);
    if (erroAlheias) throw new Error("COBRANCA_INDISPONIVEL", { cause: erroAlheias });
    return (alheias ?? []).length > 0
      ? { situacao: "so_quem_contratou" }
      : { situacao: "ok", cobrancas: [] };
  }

  // cadastro que também é de outra pessoa: a fatura pode trazer o nome e o e-mail dela
  const misturados = await clientesMisturados(
    minhas.map((a) => a.stripe_customer_id),
    userId,
  );
  const abertas = minhas.filter((a) => !misturados.has(a.stripe_customer_id));
  if (abertas.length === 0) return { situacao: "ok", cobrancas: [] };

  const stripe = createStripeClient(ambiente);
  const listas = await Promise.all(
    abertas.map((a) => faturasDaAssinatura(stripe, a.stripe_subscription_id)),
  );
  const recentes = listas
    .flat()
    .sort((a, b) => b.created - a.created)
    .slice(0, MOSTRADAS);
  const cobrancas: CobrancaDoPlano[] = await Promise.all(
    recentes.map(async (f) => ({
      id: f.id!,
      quando: new Date(f.created * 1000).toISOString(),
      valorCentavos: f.status === "paid" ? f.amount_paid : f.total,
      moeda: f.currency,
      situacao: await situacaoDa(stripe, f),
      link: f.hosted_invoice_url?.startsWith("https://") ? f.hosted_invoice_url : null,
    })),
  );
  return { situacao: "ok", cobrancas };
}
