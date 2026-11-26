import { logger } from "@/lib/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

/** Erro quando a loja gravou mas a auditoria não (a auditoria vem depois). */
export const ERRO_AUDITORIA = "SUBSCRIPTION_AUDIT_PERSIST_FAILED";

export type SubscriptionStatus = "active" | "past_due" | "canceled" | "unpaid" | "trialing";
export type BillingGateway = "stripe" | "woovi" | "manual";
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

export interface SubscriptionUpdate {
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

export async function assinaturaStripeEmVigor(
  shopId: string,
  ambiente: "live" | "sandbox",
): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("stripe_subscriptions")
    .select("id")
    .eq("shop_id", shopId)
    // só o ambiente deste checkout (teste não bloqueia produção e vice-versa)
    .eq("environment", ambiente)
    // unpaid = assinatura ainda existe (faturas em aberto): também bloqueia
    .in("status", STATUS_STRIPE_QUE_COBRA)
    .limit(1);
  if (error) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
  return (data ?? []).length > 0;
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
    .select("id")
    .eq("shop_id", shopId)
    // o ambiente configurado e SEMPRE o live (dinheiro real): trocar STRIPE_ENV
    // junto com a troca de meio não pode esconder uma assinatura real que cobra
    .in("environment", ambiente === "live" ? ["live"] : ["live", ambiente])
    .or(
      `status.in.(${STATUS_STRIPE_QUE_COBRA.join(",")}),and(status.eq.incomplete,created_at.gt.${new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()})`,
    )
    .limit(1);
  if (error) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
  return (data ?? []).length > 0;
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
  const { data, error } = await supabaseAdmin.rpc(
    "brizu_reservar_meio" as never,
    { _shop_id: shopId, _gateway: gateway, _dono: dono, _ate: ate.toISOString() } as never,
  );
  if (error) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
  return data === true;
}

/** Desfaz a reserva quando NADA foi emitido (falha definitiva antes do provedor). */
export async function liberarMeio(shopId: string, dono: string): Promise<void> {
  const { error } = await supabaseAdmin.rpc(
    "brizu_liberar_meio" as never,
    { _shop_id: shopId, _dono: dono } as never,
  );
  if (error) {
    // não liberar só atrasa o outro meio até a reserva vencer — não é perigoso
    const { logger } = await import("@/lib/logger");
    logger.error("[checkout] falha ao liberar a reserva do meio", { shopId });
  }
}

export async function pixEmDiaAte(shopId: string): Promise<string | null> {
  const { data: loja, error } = await supabaseAdmin
    .from("shops")
    .select("plan_status, plan_expires_at, plan_origem" as never)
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
  const { data: cobre, error: erroCobre } = await supabaseAdmin.rpc(
    "brizu_pix_cobre_hoje" as never,
    { _shop_id: shopId } as never,
  );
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
  const { data, error } = await supabaseAdmin.rpc(
    "brizu_gravar_estado_assinatura" as never,
    {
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
    } as never,
  );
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

/**
 * Resolve o estado atual consolidado da assinatura de uma loja.
 */
export async function getConsolidatedSubscription(shopId: string) {
  const { data: shop } = await supabaseAdmin
    .from("shops")
    .select("plan, plan_status, plan_cycle, plan_expires_at")
    .eq("id", shopId)
    .single();

  return shop;
}
