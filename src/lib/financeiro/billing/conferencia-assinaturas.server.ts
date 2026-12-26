/**
 * Conferência diária com a Stripe, para o aviso que se perdeu. Compara todas as assinaturas com o nosso espelho e relê
 * as contestações e os estornos recentes; só o que diverge é sincronizado. Consulta que falha não restringe ninguém.
 */
import type Stripe from "stripe";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  alertarContestacoesRevertidas,
  retomarAvisos,
} from "@/lib/financeiro/billing/aviso-pagamento-desfeito.server";
import { assinaturasDaCobranca } from "@/lib/financeiro/billing/pagamento-desfeito.server";
import { sincronizarAssinatura } from "@/lib/financeiro/billing/sincronizar-assinatura.server";
import {
  ErroConfigStripe,
  ambienteStripe,
  createStripeClient,
} from "@/lib/financeiro/stripe.server";
import { logger } from "@/lib/infra/logger";

const DIA_S = 86_400;
/** O plano anual vale um ano: um estorno ou uma contestação antiga ainda pode ser do período de agora. */
const JANELA_DIAS = 400;
const ORCAMENTO_MS = 60_000;

type Espelho = {
  status: string;
  cancel_at_period_end: boolean | null;
  current_period_end: string | null;
};

async function lerEspelho(ambiente: string): Promise<Map<string, Espelho>> {
  const espelho = new Map<string, Espelho>();
  for (let pagina = 0; ; pagina++) {
    const { data, error } = await supabaseAdmin
      .from("stripe_subscriptions")
      .select("stripe_subscription_id, status, cancel_at_period_end, current_period_end")
      .eq("environment", ambiente)
      .order("stripe_subscription_id")
      .range(pagina * 500, pagina * 500 + 499);
    if (error) throw new Error("conferencia_espelho_indisponivel");
    for (const l of data) espelho.set(l.stripe_subscription_id, l);
    if (data.length < 500) return espelho;
  }
}

export type ConferenciaDasAssinaturas = {
  conferidas: number;
  sincronizadas: number;
  falhas: number;
  /** não couberam no tempo desta rodada; uma lista interrompida conta como uma */
  pendentes: number;
};

export async function conferirAssinaturas(): Promise<ConferenciaDasAssinaturas> {
  const r: ConferenciaDasAssinaturas = { conferidas: 0, sincronizadas: 0, falhas: 0, pendentes: 0 };
  let ambiente: ReturnType<typeof ambienteStripe>;
  let stripe: ReturnType<typeof createStripeClient>;
  try {
    ambiente = ambienteStripe();
    stripe = createStripeClient(ambiente);
  } catch (e) {
    // sem cartão configurado não há assinatura a conferir
    if (e instanceof ErroConfigStripe && e.code === "STRIPE_NOT_CONFIGURED") return r;
    throw e;
  }
  const limite = Date.now() + ORCAMENTO_MS;
  const espelho = await lerEspelho(ambiente);
  const divergentes = new Set<string>();
  const acabouOTempo = () => {
    if (Date.now() <= limite) return false;
    r.pendentes++;
    return true;
  };

  for await (const s of stripe.subscriptions.list({ status: "all", limit: 100 })) {
    if (acabouOTempo()) break;
    r.conferidas++;
    const nosso = espelho.get(s.id);
    const acabou = s.status === "canceled" || s.status === "incomplete_expired";
    if (!nosso) {
      if (!acabou && (s.metadata?.shop_id || s.metadata?.shopId)) divergentes.add(s.id);
      continue;
    }
    const fim = s.items.data[0]?.current_period_end;
    if (
      nosso.status !== s.status ||
      !!nosso.cancel_at_period_end !== s.cancel_at_period_end ||
      (!!fim && Date.parse(nosso.current_period_end ?? "") !== fim * 1000)
    ) {
      divergentes.add(s.id);
    }
  }

  const agora = Math.floor(Date.now() / 1000);
  const cobrancas = new Map<string, Stripe.Charge | string>();
  const ganhas = new Set<string>();
  const idDe = (x: string | { id: string } | null) => (typeof x === "string" ? x : x?.id);
  for await (const d of stripe.disputes.list({
    created: { gte: agora - JANELA_DIAS * DIA_S },
    limit: 100,
  })) {
    if (acabouOTempo()) break;
    if (d.status === "won") ganhas.add(d.id);
    const id = idDe(d.charge);
    if (id) cobrancas.set(id, d.charge);
  }
  for await (const e of stripe.refunds.list({
    created: { gte: agora - JANELA_DIAS * DIA_S },
    expand: ["data.charge"],
    limit: 100,
  })) {
    if (acabouOTempo()) break;
    // estorno pedido pelo Brizu é do cliente final, conferido em outra rotina; o parcial não muda o plano
    if (!e.charge || typeof e.charge === "string" || !e.charge.refunded) continue;
    if (!e.metadata?.brizu_estorno) cobrancas.set(e.charge.id, e.charge);
  }
  for (const c of cobrancas.values()) {
    if (acabouOTempo()) continue;
    try {
      for (const id of await assinaturasDaCobranca(stripe, c)) {
        // encerrada aqui e lá: a lista acima já a compara, e não há mais o que cortar
        if (espelho.get(id)?.status !== "canceled") divergentes.add(id);
      }
    } catch {
      r.falhas++;
      logger.error("[conferencia-assinaturas] cobrança não conferida");
    }
  }

  for (const id of divergentes) {
    if (acabouOTempo()) continue;
    try {
      await sincronizarAssinatura(id, ambiente, "conferencia_diaria", stripe);
      r.sincronizadas++;
    } catch {
      r.falhas++;
      logger.error("[conferencia-assinaturas] assinatura não sincronizada", { assinatura: id });
    }
  }
  await retomarAvisos();
  try {
    await alertarContestacoesRevertidas(ganhas);
  } catch {
    r.falhas++;
    logger.error("[conferencia-assinaturas] contestações revertidas não conferidas");
  }
  return r;
}
