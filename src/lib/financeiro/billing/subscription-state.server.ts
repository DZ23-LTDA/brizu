import { logger } from "@/lib/infra/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { resolveStripePrice } from "@/lib/financeiro/billing/catalog";

/** Erro quando a loja gravou mas a auditoria não (a auditoria vem depois). */
export const ERRO_AUDITORIA = "SUBSCRIPTION_AUDIT_PERSIST_FAILED";

export type SubscriptionStatus = "active" | "past_due" | "canceled" | "unpaid" | "trialing";
type BillingGateway = "stripe" | "woovi" | "manual";
export type BillingCycle = "monthly" | "sixMonth" | "yearly";

/**
 * Normaliza o ciclo vindo do banco (`shops.plan_cycle` é `text`) para o união
 * fechada usada aqui. Valor desconhecido cai em "monthly" — o ciclo mais curto,
 * que é o conservador: nunca estende validade de plano por engano.
 */
export function toBillingCycle(value: string | null | undefined): BillingCycle {
  if (value === "sixMonth") return "sixMonth";
  return value === "yearly" ? "yearly" : "monthly";
}

interface SubscriptionUpdate {
  shopId: string;
  status: SubscriptionStatus;
  plan: string;
  cycle: BillingCycle;
  gateway: BillingGateway;
  expiresAt: string | null;
  gatewaySubscriptionId?: string | null;
  gatewayCustomerId?: string | null;
  metadata?: Record<string, unknown>;
  /**
   * Gravação atômica no banco (public.brizu_gravar_estado_assinatura): status e
   * vencimento decididos e escritos num único UPDATE. Com ela, `expiresAt` é
   * ignorado — o vencimento vem do período (atraso: início do período, nunca
   * avança; demais: fim do período). `esperado`: só grava se a loja ainda
   * estiver nesse status/vencimento; se não estiver, nada é gravado e o retorno
   * traz `skipped: true`.
   */
  atomico?: {
    inicioPeriodo: string | null;
    fimPeriodo: string | null;
    esperado?: { status: string; vencimento: string };
    /** Instante da consulta à Stripe: estado mais antigo que o gravado é recusado. */
    versao?: string;
    /**
     * Rebaixamento (atraso/cancelamento) deste gateway só vale se o plano atual
     * veio dele mesmo (ou a loja já não está em dia): plano em dia pago por
     * outro gateway (ex.: Pix) fica intacto.
     */
    rebaixarSoDaOrigem?: BillingGateway;
  };
}

/**
 * Módulo centralizado para gerir o estado de assinatura dos tenants.
 * TODA alteração em shops.plan_status deve passar por aqui.
 */
/**
 * "Pix vale até acabar" (decisão do dono, 2026-11-25): enquanto um Pix pago
 * cobre a loja, a assinatura no cartão não muda o plano — então o checkout de
 * cartão é recusado nesse período (senão o cliente pagaria sem receber nada).
 * Devolve o vencimento do Pix em dia, ou null.
 */
/**
 * A loja já tem assinatura Stripe em vigor (qualquer plano)? Troca de plano é
 * pelo portal da Stripe — um checkout novo criaria uma SEGUNDA assinatura.
 */
/**
 * Assinatura que ainda existe e pode voltar a cobrar: em vigor, em atraso,
 * com faturas em aberto (unpaid) ou pausada. Fonte única para os dois lados.
 */
export const STATUS_STRIPE_QUE_COBRA = ["active", "trialing", "past_due", "unpaid", "paused"];

type LinhaDoEspelho = { user_id: string; status: string; cancel_at_period_end: boolean | null };

/** De quem deixou de ser a dona e já não renova (confirmado na Stripe): vale até o fim do período pago, sem cobrar. */
export const acabaSozinha = (l: LinhaDoEspelho, dona: string) =>
  l.user_id !== dona &&
  l.cancel_at_period_end === true &&
  (l.status === "active" || l.status === "trialing");

/** A de quem saiu, sem renovação marcada e com o pagamento desfeito: não cobra ninguém nem dá acesso. */
const deQuemSaiuSemValor = (l: LinhaDoEspelho, dona: string) =>
  l.user_id !== dona && l.cancel_at_period_end === true && l.status === "unpaid";

/** Alguma destas assinaturas impede uma compra nova? A de quem saiu, com o fim confirmado, não impede. */
async function algumaImpede(shopId: string, linhas: LinhaDoEspelho[]): Promise<boolean> {
  if (!linhas.some((l) => l.cancel_at_period_end)) return linhas.length > 0;
  const { data, error } = await supabaseAdmin
    .from("shops")
    .select("owner_id")
    .eq("id", shopId)
    .maybeSingle();
  if (error || !data) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
  return linhas.some(
    (l) => !acabaSozinha(l, data.owner_id) && !deQuemSaiuSemValor(l, data.owner_id),
  );
}

/**
 * Até quando este plano está pago pela assinatura de quem deixou de ser a dona, ou null. A dona de agora assina com a
 * primeira cobrança nessa data: nem buraco, nem o mesmo período pago duas vezes. Só para o MESMO plano: em outro, o
 * período barato que já foi pago daria o plano caro de graça. Plano e data são os da assinatura, não os da loja: numa
 * concessão da plataforma, os da loja são os da concessão, e a cobrança da nova dona iria parar no fim dela.
 */
export async function pagoPorQuemSaiuAte(
  shopId: string,
  ambiente: "live" | "sandbox",
  plano: string,
): Promise<Date | null> {
  const [loja, espelho] = await Promise.all([
    supabaseAdmin.from("shops").select("owner_id").eq("id", shopId).maybeSingle(),
    supabaseAdmin
      .from("stripe_subscriptions")
      .select("user_id, status, cancel_at_period_end, price_id, current_period_end")
      .eq("shop_id", shopId)
      .eq("environment", ambiente)
      .in("status", ["active", "trialing"]),
  ]);
  if (loja.error || !loja.data || espelho.error) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
  const dona = loja.data.owner_id;
  const fins = (espelho.data ?? [])
    .filter((l) => acabaSozinha(l, dona) && resolveStripePrice(l.price_id)?.tier === plano)
    .map((l) => Date.parse(l.current_period_end ?? ""))
    .filter((fim) => fim > Date.now());
  return fins.length ? new Date(Math.max(...fins)) : null;
}

export async function assinaturaStripeEmVigor(
  shopId: string,
  ambiente: "live" | "sandbox",
): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("stripe_subscriptions")
    .select("user_id, status, cancel_at_period_end")
    .eq("shop_id", shopId)
    // só o ambiente deste checkout (teste não bloqueia produção e vice-versa)
    .eq("environment", ambiente)
    // unpaid = assinatura ainda existe (faturas em aberto): também bloqueia
    .in("status", STATUS_STRIPE_QUE_COBRA);
  if (error) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
  return algumaImpede(shopId, data ?? []);
}

/**
 * A loja tem assinatura Stripe que ainda cobra (em vigor, em atraso com
 * retentativas, ou aguardando o banco) neste ambiente? Enquanto houver, o Pix
 * pela Woovi não é gerado. Sessão aberta é coberta pela reserva do meio.
 */
export async function stripePodeCobrar(
  shopId: string,
  ambiente: "live" | "sandbox",
): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("stripe_subscriptions")
    .select("user_id, status, cancel_at_period_end")
    .eq("shop_id", shopId)
    // o ambiente configurado e SEMPRE o live (dinheiro real): trocar STRIPE_ENV
    // junto com a troca de meio não pode esconder uma assinatura real que cobra
    .in("environment", ambiente === "live" ? ["live"] : ["live", ambiente])
    .or(
      `status.in.(${STATUS_STRIPE_QUE_COBRA.join(",")}),and(status.eq.incomplete,created_at.gt.${new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()})`,
    );
  if (error) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
  return algumaImpede(shopId, data ?? []);
}

/**
 * Reserva o meio de pagamento da loja ANTES de chamar o provedor (barreira
 * atômica no banco; regras em 20261124001410). false = outro meio (ou outro Pix)
 * ainda pode ser pago — não emite nada.
 */
export async function reservarMeio(
  shopId: string,
  gateway: "stripe" | "woovi",
  dono: string,
  ate: Date,
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("brizu_reservar_meio", {
    _shop_id: shopId,
    _gateway: gateway,
    _dono: dono,
    _ate: ate.toISOString(),
  });
  if (error) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
  return data === true;
}

/** Desfaz a reserva quando NADA foi emitido (falha definitiva antes do provedor). */
export async function liberarMeio(shopId: string, dono: string): Promise<void> {
  const { error } = await supabaseAdmin.rpc("brizu_liberar_meio", {
    _shop_id: shopId,
    _dono: dono,
  });
  if (error) {
    // não liberar só atrasa o outro meio até a reserva vencer — não é perigoso
    const { logger } = await import("@/lib/infra/logger");
    logger.error("[checkout] falha ao liberar a reserva do meio", { shopId });
  }
}

export async function pixEmDiaAte(shopId: string): Promise<string | null> {
  const { data: loja, error } = await supabaseAdmin
    .from("shops")
    .select("plan_status, plan_expires_at, plan_origem")
    .eq("id", shopId)
    .maybeSingle();
  if (error) throw new Error("PIX_STATUS_UNAVAILABLE");
  const l = loja as {
    plan_status?: string | null;
    plan_expires_at?: string | null;
    plan_origem?: string | null;
  } | null;
  // Pix ou origem desconhecida (loja antiga) — com Pix cobrindo hoje, abaixo
  if (!l || (l.plan_origem !== "woovi" && l.plan_origem != null)) return null;
  if (!["active", "trialing"].includes(l.plan_status ?? "")) return null;
  if (l.plan_expires_at && Date.parse(l.plan_expires_at) <= Date.now()) return null;
  const { data: cobre, error: erroCobre } = await supabaseAdmin.rpc("brizu_pix_cobre_hoje", {
    _shop_id: shopId,
  });
  if (erroCobre) throw new Error("PIX_STATUS_UNAVAILABLE");
  return cobre ? (l.plan_expires_at ?? "sem_prazo") : null;
}

export async function updateSubscriptionState(update: SubscriptionUpdate) {
  const {
    shopId,
    status,
    plan,
    cycle,
    gateway,
    expiresAt,
    gatewaySubscriptionId,
    gatewayCustomerId,
  } = update;

  // 1. Atualiza o espelho derivado na tabela principal shops
  // Toda gravação (Stripe, Pix, manual, rotina) passa pelo MESMO UPDATE
  // atômico e versionado no banco (public.brizu_gravar_estado_assinatura):
  // nenhum caminho sobrescreve às cegas uma decisão mais nova de outro.
  // Sem `atomico` (Pix, manual, override): vencimento = `expiresAt` e SEM
  // versão — a versão ordena só as consultas à Stripe; carimbar Pix/manual com
  // o relógio faria o webhook descartar um pagamento legítimo consultado antes.
  const regra = update.atomico ?? {
    inicioPeriodo: expiresAt ?? null,
    fimPeriodo: expiresAt ?? null,
  };
  const { inicioPeriodo, fimPeriodo, esperado, versao, rebaixarSoDaOrigem } = regra as NonNullable<
    SubscriptionUpdate["atomico"]
  >;
  const { data, error } = await supabaseAdmin.rpc("brizu_gravar_estado_assinatura", {
    _shop_id: shopId,
    _status: status,
    _plan: plan,
    _cycle: cycle,
    _inicio_periodo: inicioPeriodo,
    _fim_periodo: fimPeriodo,
    _esperado_status: esperado?.status ?? null,
    _esperado_vencimento: esperado?.vencimento ?? null,
    _versao: versao ?? null,
    _origem: gateway,
    _rebaixar_so_da_origem: rebaixarSoDaOrigem ?? null,
  } as never);
  const linha = (Array.isArray(data) ? data[0] : data) as
    | { gravado?: boolean; vencimento?: string | null }
    | null
    | undefined;
  if (error || !linha) {
    logger.error("[billing] gravacao do estado da assinatura sem confirmacao");
    throw new Error("SUBSCRIPTION_STATE_PERSIST_FAILED");
  }
  if (!linha.gravado) {
    // loja mudou desde a leitura (ex.: renovação no meio) ou já tem estado mais
    // novo: quem pediu `atomico` trata o "nada gravado"; os demais falham
    if (update.atomico && (esperado || versao || rebaixarSoDaOrigem)) {
      return { success: false, skipped: true as const };
    }
    logger.error("[billing] gravacao do estado da assinatura sem confirmacao");
    throw new Error("SUBSCRIPTION_STATE_PERSIST_FAILED");
  }
  const vencimentoGravado = linha.vencimento ?? null;

  // 2. Registra log de auditoria
  const { data: audit, error: auditError } = await supabaseAdmin
    .from("integration_logs")
    .insert({
      shop_id: shopId,
      provider: gateway,
      kind: "billing",
      event: "subscription_state_changed",
      status: status === "active" ? "ok" : "warn",
      payload: {
        status,
        plan,
        cycle,
        expiresAt: vencimentoGravado,
        gatewaySubscriptionId,
        gatewayCustomerId,
        ...(update.metadata || {}),
      },
    })
    .select("id")
    .maybeSingle();
  if (auditError || !audit) {
    logger.error("[billing] auditoria da assinatura sem confirmacao");
    throw new Error(ERRO_AUDITORIA);
  }

  return { success: true };
}
