/**
 * B11.4 — pagamento online do agendamento público (cliente sem login).
 *
 * Quem pede é provado pelo token de posse (token-agendamento.server.ts); a loja e
 * o cliente saem dele, nunca do pedido. A cobrança em si é a da B11.1
 * (cobrancaDoAgendamento): idempotente por agendamento, reaproveita a sessão viva.
 */
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/logger";
import {
  RESERVA_MINIMA_DO_HORARIO_MS,
  cobrancaDoAgendamento,
  politicaDaLoja,
  taxaDaPlataforma,
  valorACobrar,
  type ResultadoCobranca,
} from "@/lib/quest/cobranca-cliente.server";
import type { PosseDoAgendamento } from "@/lib/quest/token-agendamento.server";
import { escolherPagamento } from "@/lib/pagamento-agendamento";

export type SituacaoDoPagamento =
  | "pago"
  | "aguardando"
  | "contestado"
  | "estornado"
  | "pendente"
  | "sem_cobranca";

export type RespostaDoPagamento =
  | { tipo: "sem_cobranca" }
  | { tipo: "ja_pago"; situacao: "pago" | "aguardando" | "contestado" }
  | { tipo: "checkout"; url: string; pagamentoId: string; valorCentavos: number }
  | {
      tipo: "indisponivel";
      motivo: Extract<ResultadoCobranca, { tipo: "indisponivel" }>["motivo"];
    };

/** Cliente da Stripe criado só quando a cobrança precisa dele. */
type FabricaStripe = () => Pick<Stripe, "checkout">;

/* --------------------------- previsão (pública) -------------------------- */

/**
 * Se a loja cobra online por este serviço, quanto e por quais meios. Só dados
 * públicos (o preço já aparece na vitrine); serve para o assistente avisar ANTES
 * que o pagamento será na página da Stripe.
 */
export async function previsaoDaCobranca(
  lojaId: string,
  servicoId: string,
): Promise<{ cobraOnline: boolean; valorCentavos: number; meios: Array<"card" | "pix"> }> {
  const nada = { cobraOnline: false, valorCentavos: 0, meios: [] as Array<"card" | "pix"> };
  const [{ data: conta, error: erroConta }, { data: servico, error: erroServico }] =
    await Promise.all([
      supabaseAdmin
        .from("tenant_payment_accounts")
        .select(
          "stripe_status, card_enabled, pix_enabled, policy_type, deposit_type, deposit_value",
        )
        .eq("shop_id", lojaId)
        .maybeSingle(),
      // só serviço que a vitrine mostra: o preço de serviço interno não vaza
      supabaseAdmin
        .from("services")
        .select("price, shop_id")
        .eq("id", servicoId)
        .eq("active", true)
        .eq("public_visible", true)
        .maybeSingle(),
    ]);
  if (erroConta || erroServico) throw new Error("PREVISAO_LEITURA_FALHOU");
  if (!conta || !servico || (servico as { shop_id?: string }).shop_id !== lojaId) return nada;
  const c = conta as {
    stripe_status: string;
    card_enabled: boolean;
    pix_enabled: boolean;
    policy_type: string;
    deposit_type: string | null;
    deposit_value: number | string | null;
  };
  if (c.stripe_status !== "ACTIVE") return nada;
  const meios: Array<"card" | "pix"> = [];
  if (c.card_enabled) meios.push("card");
  if (c.pix_enabled) meios.push("pix");
  if (meios.length === 0) return nada;
  const preco = Math.round(Number((servico as { price?: number | null }).price ?? 0) * 100);
  const valor = valorACobrar(preco, politicaDaLoja(c));
  // a mesma recusa da cobrança: com a taxa da plataforma inválida, não promete online
  if (valor > 0 && taxaDaPlataforma(valor) === null) return nada;
  return valor > 0 ? { cobraOnline: true, valorCentavos: valor, meios } : nada;
}

/* ------------------------------- situação -------------------------------- */

// CHARGEBACK NÃO é "pago": o dinheiro foi retirado da loja pela contestação
const PAGO = ["PAID", "PARTIALLY_REFUNDED"];

/** Situação do pagamento online do agendamento, pela posse provada. */
export async function situacaoDoPagamento(posse: PosseDoAgendamento): Promise<SituacaoDoPagamento> {
  const { data: ag, error: erroAg } = await supabaseAdmin
    .from("appointments")
    .select("id, shop_id, client_id")
    .eq("id", posse.agendamentoId)
    .maybeSingle();
  if (erroAg) throw new Error("SITUACAO_LEITURA_FALHOU");
  // o token é assinado, mas o agendamento tem de continuar sendo desta loja e cliente
  if (!ag || ag.shop_id !== posse.lojaId || ag.client_id !== posse.clienteId) {
    return "sem_cobranca";
  }
  const { data, error } = await supabaseAdmin
    .from("customer_payments")
    .select("status, amount_cents, method, created_at")
    .eq("shop_id", posse.lojaId)
    .eq("appointment_id", posse.agendamentoId)
    .eq("provider", "STRIPE");
  if (error) throw new Error("SITUACAO_LEITURA_FALHOU");
  // a mesma escolha do painel da loja: as duas telas nunca discordam
  const linha = escolherPagamento(
    (data ?? []) as { status: string; amount_cents: number; method: string; created_at: string }[],
  );
  if (!linha) return "sem_cobranca";
  if (linha.status === "CHARGEBACK") return "contestado";
  if (PAGO.includes(linha.status)) return "pago";
  if (linha.status === "REFUNDED") return "estornado";
  if (linha.status === "PROCESSING") return "aguardando";
  return "pendente";
}

/* --------------------------------- pagar --------------------------------- */

/**
 * Abre (ou reaproveita) o Checkout do agendamento. "Já pago" vem separado em
 * pago x aguardando (Pix gerado e não compensado): a tela nunca diz "pago" para
 * um Pix ainda pendente.
 */
export async function pagarAgendamento(
  posse: PosseDoAgendamento,
  stripe: FabricaStripe,
): Promise<RespostaDoPagamento> {
  let resultado: ResultadoCobranca;
  let cliente: Pick<Stripe, "checkout"> | null = null;
  try {
    resultado = await cobrancaDoAgendamento(
      posse.agendamentoId,
      { lojaId: posse.lojaId, clienteId: posse.clienteId },
      {
        // a fábrica só roda se a cobrança chegar à Stripe (loja sem cobrança online
        // não precisa de chave nenhuma)
        get stripe() {
          cliente ??= stripe();
          return cliente;
        },
      },
    );
  } catch (e) {
    logger.error("[pagamento-agendamento] cobrança falhou", e, {
      agendamento: posse.agendamentoId,
    });
    return { tipo: "indisponivel", motivo: "tentar_de_novo" };
  }
  if (resultado.tipo !== "ja_pago") return resultado;
  const situacao = await situacaoDoPagamento(posse);
  return {
    tipo: "ja_pago",
    situacao:
      situacao === "aguardando" ? "aguardando" : situacao === "contestado" ? "contestado" : "pago",
  };
}

/**
 * Chamado na resposta do agendamento recém-criado. Loja sem política de cobrança
 * online responde na hora, sem tocar na Stripe; com política, abre a cobrança, que
 * grava a reserva do horário antes da Stripe (B11.3): quem fechar a aba não deixa
 * um agendamento pendente sem reserva.
 */
export async function cobrancaAposAgendar(
  posse: PosseDoAgendamento,
  stripe: FabricaStripe,
): Promise<RespostaDoPagamento> {
  const { data: conta, error } = await supabaseAdmin
    .from("tenant_payment_accounts")
    .select("policy_type")
    .eq("shop_id", posse.lojaId)
    .maybeSingle();
  if (error) {
    // não dá para saber se a loja cobra: reserva com prazo, a varredura libera
    await garantirReservaDoHorario(posse);
    return { tipo: "indisponivel", motivo: "tentar_de_novo" };
  }
  const politica = (conta as { policy_type?: string } | null)?.policy_type ?? "NONE";
  if (politica !== "FULL" && politica !== "DEPOSIT") return { tipo: "sem_cobranca" };
  const r = await pagarAgendamento(posse, stripe);
  // Falha transitória: a cobrança pode não ter chegado a gravar a reserva. Sem
  // prazo, o pendente nunca seria liberado; com prazo, a varredura o libera se
  // ninguém pagar. (Recusa definitiva da loja — subconta inativa, sem meio, taxa,
  // Stripe bloqueada — segue o fluxo normal, de pagar no local: sem reserva.)
  if (r.tipo === "indisponivel" && r.motivo === "tentar_de_novo") {
    await garantirReservaDoHorario(posse);
  }
  return r;
}

/**
 * Grava a reserva do horário (payment_hold_until) se ainda não houver: o mesmo
 * prazo mínimo da cobrança. Só em agendamento pendente desta loja e cliente.
 * Não lança: sem a reserva, o pior caso é o pendente comum (a loja confirma).
 */
export async function garantirReservaDoHorario(posse: PosseDoAgendamento): Promise<void> {
  const ate = new Date(Date.now() + RESERVA_MINIMA_DO_HORARIO_MS).toISOString();
  // payment_hold_until vem da migração 20261124001560 (B11.3); ainda fora dos tipos
  const { error } = await supabaseAdmin
    .from("appointments")
    .update({ payment_hold_until: ate } as never)
    .eq("id", posse.agendamentoId)
    .eq("shop_id", posse.lojaId)
    .eq("client_id", posse.clienteId)
    .eq("status", "pending")
    .is("payment_hold_until" as never, null);
  if (error) {
    logger.error("[pagamento-agendamento] reserva do horário não gravada", error, {
      agendamento: posse.agendamentoId,
    });
  }
}
