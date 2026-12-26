import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { CobrancaDaLoja } from "@/lib/financeiro/billing/cartao-e-faturas";
import {
  acabaSozinha,
  STATUS_STRIPE_QUE_COBRA,
} from "@/lib/financeiro/billing/subscription-state.server";
import type { StripeEnv } from "@/lib/financeiro/stripe.server";

type Cadastro =
  | { tipo: "sem_cadastro" }
  /** acaba: já não renova; vale até o fim do período que a outra pessoa pagou */
  | { tipo: "de_outra_pessoa"; acaba: boolean }
  | { tipo: "misturado"; assinatura: string; cancelaNoFim: boolean }
  | { tipo: "cadastro"; clienteId: string; assinatura: string; cancelaNoFim: boolean };

/**
 * Quais destes clientes do provedor também estão ligados a outra pessoa, em qualquer loja. Até a R64 o
 * checkout reaproveitava o último cliente da LOJA: depois de uma troca de dona, a nova contratava dentro do
 * cadastro da anterior, com o cartão, o e-mail e as faturas dela. Esses cadastros não servem a ninguém.
 */
export async function clientesMisturados(clientes: string[], userId: string): Promise<Set<string>> {
  if (clientes.length === 0) return new Set();
  const { data, error } = await supabaseAdmin
    .from("stripe_subscriptions")
    .select("stripe_customer_id")
    .in("stripe_customer_id", clientes)
    .neq("user_id", userId);
  if (error) throw new Error("COBRANCA_INDISPONIVEL", { cause: error });
  return new Set((data ?? []).map((linha) => linha.stripe_customer_id));
}

/** O cliente do provedor que esta pessoa já tem nesta loja, para reaproveitar no checkout; null = criar um. */
export async function clienteDaPessoa(
  shopId: string,
  userId: string,
  ambiente: StripeEnv,
): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from("stripe_subscriptions")
    .select("stripe_customer_id")
    .eq("shop_id", shopId)
    .eq("user_id", userId)
    .eq("environment", ambiente)
    .neq("stripe_customer_id", "")
    .order("updated_at", { ascending: false });
  if (error) throw new Error("COBRANCA_INDISPONIVEL", { cause: error });
  const clientes = (data ?? []).map((linha) => linha.stripe_customer_id);
  const misturados = await clientesMisturados(clientes, userId);
  return clientes.find((cliente) => !misturados.has(cliente)) ?? null;
}

/**
 * O cliente do provedor que esta pessoa pode abrir para esta loja. O portal mostra cartão, e-mail e
 * faturas de quem contratou: só vale o cadastro feito pela própria conta (`user_id`). Depois de uma
 * troca de dona, a nova não vê os dados da anterior. Cadastro que também tem assinatura de outra pessoa não
 * abre para nenhuma das duas ("misturado"). A assinatura que ainda cobra vem antes das encerradas. Leitura
 * que falha lança: nunca vira "sem cadastro".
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
  const alheias = linhas.filter(cobra);
  if (!escolhida && alheias.length > 0) {
    return { tipo: "de_outra_pessoa", acaba: alheias.every((l) => acabaSozinha(l, userId)) };
  }
  if (minhas.length === 0) return { tipo: "sem_cadastro" };
  const misturados = await clientesMisturados(
    minhas.map((linha) => linha.stripe_customer_id),
    userId,
  );
  const cadastro =
    escolhida ?? minhas.find((linha) => !misturados.has(linha.stripe_customer_id)) ?? minhas[0];
  const situacao = {
    assinatura: cadastro.status,
    cancelaNoFim: cadastro.cancel_at_period_end === true,
  };
  if (misturados.has(cadastro.stripe_customer_id)) return { tipo: "misturado", ...situacao };
  return { tipo: "cadastro", clienteId: cadastro.stripe_customer_id, ...situacao };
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
  if (cadastro.tipo === "de_outra_pessoa") {
    return { situacao: "de_outra_pessoa", acaba: cadastro.acaba };
  }
  if (cadastro.tipo === "cadastro" || cadastro.tipo === "misturado") {
    return {
      situacao: cadastro.tipo === "cadastro" ? "com_cadastro" : "cadastro_misturado",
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
