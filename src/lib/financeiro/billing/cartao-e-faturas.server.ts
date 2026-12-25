import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { CobrancaDaLoja } from "@/lib/financeiro/billing/cartao-e-faturas";
import { STATUS_STRIPE_QUE_COBRA } from "@/lib/financeiro/billing/subscription-state.server";
import type { StripeEnv } from "@/lib/financeiro/stripe.server";

type Cadastro =
  | { tipo: "sem_cadastro" }
  | { tipo: "de_outra_pessoa" }
  | { tipo: "cadastro"; clienteId: string; assinatura: string; cancelaNoFim: boolean };

/**
 * O cliente do provedor que esta pessoa pode abrir para esta loja. O portal mostra cartão, e-mail e
 * faturas de quem contratou: só vale o cadastro feito pela própria conta (`user_id`). Depois de uma
 * troca de dona, a nova não vê os dados da anterior. A assinatura que ainda cobra vem antes das
 * encerradas. Leitura que falha lança: nunca vira "sem cadastro".
 */
export async function cadastroNaStripe(
  shopId: string,
  userId: string,
  ambiente: StripeEnv,
): Promise<Cadastro> {
  const { data, error } = await supabaseAdmin
    .from("stripe_subscriptions")
    .select("user_id, stripe_customer_id, status, cancel_at_period_end")
    .eq("shop_id", shopId)
    .eq("environment", ambiente)
    .order("updated_at", { ascending: false });
  if (error) throw new Error("COBRANCA_INDISPONIVEL", { cause: error });

  const cobra = (linha: { status: string }) => STATUS_STRIPE_QUE_COBRA.includes(linha.status);
  const linhas = (data ?? []).filter((linha) => linha.stripe_customer_id);
  const minhas = linhas.filter((linha) => linha.user_id === userId);
  const escolhida = minhas.find(cobra);
  // a cobrança em vigor é de outra pessoa: dizer isso vale mais que mostrar uma assinatura antiga
  if (!escolhida && linhas.some(cobra)) return { tipo: "de_outra_pessoa" };
  const cadastro = escolhida ?? minhas[0];
  if (!cadastro) return { tipo: "sem_cadastro" };
  return {
    tipo: "cadastro",
    clienteId: cadastro.stripe_customer_id,
    assinatura: cadastro.status,
    cancelaNoFim: cadastro.cancel_at_period_end === true,
  };
}

/** Situação da cobrança do plano para a tela. O id do cliente no provedor não sai do servidor. */
export async function lerCobrancaDaLoja(
  shopId: string,
  userId: string,
  ambiente: StripeEnv,
): Promise<CobrancaDaLoja> {
  const { data: dona, error: erroDona } = await supabaseAdmin.rpc("is_shop_primary_owner", {
    _shop_id: shopId,
    _user_id: userId,
  });
  if (erroDona) throw new Error("COBRANCA_INDISPONIVEL", { cause: erroDona });
  if (dona !== true) return { situacao: "nao_e_dona" };

  const cadastro = await cadastroNaStripe(shopId, userId, ambiente);
  if (cadastro.tipo === "de_outra_pessoa") return { situacao: "de_outra_pessoa" };
  if (cadastro.tipo === "cadastro") {
    return {
      situacao: "com_cadastro",
      assinatura: cadastro.assinatura,
      cancelaNoFim: cadastro.cancelaNoFim,
    };
  }
  const { data: loja, error: erroLoja } = await supabaseAdmin
    .from("shops")
    .select("plan_origem")
    .eq("id", shopId)
    .maybeSingle();
  if (erroLoja) throw new Error("COBRANCA_INDISPONIVEL", { cause: erroLoja });
  return { situacao: "sem_cadastro", origem: loja?.plan_origem ?? null };
}
