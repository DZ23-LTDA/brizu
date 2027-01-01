import type { Database } from "@/integrations/supabase/types";
import { ambienteStripe } from "@/lib/financeiro/stripe.server";
import { resolveStripePrice } from "@/lib/financeiro/billing/catalog";
import { CARENCIA_DIAS } from "@/lib/financeiro/billing/trial";
import { logger } from "@/lib/infra/logger";

export type Concessao = Database["public"]["Tables"]["subscription_overrides"]["Row"];

/**
 * Concede um plano à mão: registro, estado da loja e auditoria numa transação só no banco (brizu_criar_override), que
 * devolve a concessão gravada. Quem chama já passou por assertSuperAdmin.
 */
export async function conceder(dados: {
  shop_id: string;
  new_plan: string;
  source: string;
  action: string;
  reason?: string | null;
  amount_cents?: number;
  expires_at?: string | null;
  granted_by: string;
}): Promise<Concessao> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.rpc("brizu_criar_override", {
    _shop_id: dados.shop_id,
    _new_plan: dados.new_plan,
    _source: dados.source,
    _action: dados.action,
    _reason: dados.reason ?? null,
    _amount_cents: dados.amount_cents ?? 0,
    _expires_at: dados.expires_at || null,
    _granted_by: dados.granted_by,
  } as never);
  if (error || !data) {
    logger.error("[billing-override] override não gravado", {
      shopId: dados.shop_id,
      motivo: error?.message,
      codigo: error?.code,
    });
    throw new Error("billing_override_falhou");
  }
  return data as unknown as Concessao;
}

/**
 * Revoga a concessão e devolve a loja ao que ela paga de fato. O espelho da Stripe guarda o preço, e só o catálogo sabe
 * de que plano ele é: por isso o plano vai daqui, e o banco recusa se a assinatura mudou no meio.
 */
export async function revogar(
  id: string,
  motivo: string,
  por: string | null,
): Promise<{ shopId: string }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: concessao, error: erroDaLeitura } = await supabaseAdmin
    .from("subscription_overrides")
    .select("shop_id")
    .eq("id", id)
    .maybeSingle();
  if (erroDaLeitura) throw new Error(erroDaLeitura.message);
  if (!concessao) throw new Error("Concessão não encontrada. Nada foi alterado.");

  const ambientes = Array.from(new Set(["live", ambienteStripe()]));
  for (let tentativa = 1; ; tentativa += 1) {
    const { data: assinaturas, error: erroDaAssinatura } = await supabaseAdmin
      .from("stripe_subscriptions")
      .select("stripe_subscription_id, price_id, status")
      .eq("shop_id", concessao.shop_id)
      .in("environment", ambientes)
      .in("status", ["active", "trialing", "past_due"])
      .order("created_at", { ascending: false })
      .order("stripe_subscription_id");
    if (erroDaAssinatura) throw new Error(erroDaAssinatura.message);
    const atual = assinaturas.find((a) => a.status !== "past_due") ?? assinaturas[0];
    const plano = resolveStripePrice(atual?.price_id);
    const { error } = await supabaseAdmin.rpc("brizu_revogar_override", {
      _override_id: id,
      _motivo: motivo,
      _por: por,
      _ambientes: ambientes,
      _assinatura: atual?.stripe_subscription_id ?? null,
      _preco: atual?.price_id ?? null,
      _situacao: atual?.status ?? null,
      _plano: plano?.tier ?? null,
      _ciclo: plano?.cycle ?? null,
    } as never);
    if (!error) return { shopId: concessao.shop_id };
    if (error.message.includes("assinatura_mudou") && tentativa < 3) continue;
    logger.error("[billing-override] concessão não revogada", {
      shopId: concessao.shop_id,
      motivo: error.message,
      codigo: error.code,
    });
    throw new Error(mensagem(error.message));
  }
}

/**
 * Encerra as concessões com prazo vencido, para o estabelecimento voltar ao que paga: sem isto, o plano concedido ficava
 * gravado. Bloqueio e quem tem ou teve assinatura na Stripe voltam já ao que a cobrança diz, pago ou cancelado; os demais
 * esperam a carência, para não cortar antes do aviso.
 */
export async function encerrarVencidas(): Promise<{ encerradas: number; falhas: number }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const agora = Date.now();
  const { data, error } = await supabaseAdmin
    .from("subscription_overrides")
    .select("id, shop_id, action, expires_at")
    .eq("active", true)
    .lt("expires_at", new Date(agora).toISOString())
    .order("expires_at")
    .limit(500);
  if (error) throw new Error(error.message);
  const resultado = { encerradas: 0, falhas: 0 };
  if (data.length === 0) return resultado;
  const { data: assinaturas, error: erroDasAssinaturas } = await supabaseAdmin
    .from("stripe_subscriptions")
    .select("shop_id")
    .in(
      "shop_id",
      data.map((c) => c.shop_id),
    );
  if (erroDasAssinaturas) throw new Error(erroDasAssinaturas.message);
  const comAssinatura = new Set(assinaturas.map((a) => a.shop_id));
  const fimDaCarencia = agora - CARENCIA_DIAS * 24 * 3600 * 1000;
  for (const c of data) {
    const imediata = c.action === "cancel" || c.action === "block" || comAssinatura.has(c.shop_id);
    if (!imediata && new Date(c.expires_at!).getTime() > fimDaCarencia) continue;
    try {
      await revogar(c.id, "prazo encerrado", null);
      resultado.encerradas += 1;
    } catch {
      resultado.falhas += 1;
    }
  }
  return resultado;
}

function mensagem(erro: string): string {
  if (erro.includes("concessao_ja_revogada"))
    return "Esta concessão já foi revogada. Atualize a página.";
  if (erro.includes("plano_da_assinatura_desconhecido"))
    return "O preço da assinatura não está no catálogo de planos. Nada foi alterado.";
  if (erro.includes("assinatura_mudou"))
    return "A assinatura mudou durante a revogação. Nada foi alterado; tente de novo.";
  return "Não foi possível revogar. Nada foi alterado.";
}
