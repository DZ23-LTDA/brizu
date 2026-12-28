/**
 * B11.4 — pagamento online do agendamento público (cliente sem login).
 *
 * Quem pede é provado pelo token de posse (token-agendamento.server.ts); a loja e
 * o cliente saem dele, nunca do pedido. A cobrança em si é a da B11.1
 * (cobrancaDoAgendamento): idempotente por agendamento, reaproveita a sessão viva.
 */
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { NENHUM_PROFISSIONAL } from "@/lib/agenda/valor-do-servico.server";
import { logger } from "@/lib/infra/logger";
import {
  cobrancaDoAgendamento,
  politicaDaLoja,
  taxaDaPlataforma,
  valorACobrar,
  type ResultadoCobranca,
} from "@/lib/financeiro/cobranca-cliente.server";
import type { PosseDoAgendamento } from "@/lib/quest/token-agendamento.server";
import { vendaOnlineLiberada } from "@/lib/financeiro/venda-online-liberada.server";
import { escolherPagamento } from "@/lib/financeiro/pagamento-agendamento";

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
  profissionalId: string | null,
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
      // só serviço que a vitrine mostra: o preço de serviço interno não vaza. O valor é o que a reserva grava
      // (o próprio do profissional, quando existe), lido na mesma consulta
      supabaseAdmin
        .from("services")
        .select("price, professional_services(price)")
        .eq("id", servicoId)
        .eq("shop_id", lojaId)
        .eq("active", true)
        .eq("public_visible", true)
        .eq("professional_services.shop_id", lojaId)
        .eq("professional_services.professional_id", profissionalId ?? NENHUM_PROFISSIONAL)
        .maybeSingle(),
    ]);
  if (erroConta || erroServico) throw new Error("PREVISAO_LEITURA_FALHOU");
  if (!conta || !servico) return nada;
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
  const preco = Math.round(
    Number(servico.professional_services[0]?.price ?? servico.price ?? 0) * 100,
  );
  const valor = valorACobrar(preco, politicaDaLoja(c));
  // a mesma recusa da cobrança: com a taxa da plataforma inválida, não promete online
  if (valor > 0 && taxaDaPlataforma(valor) === null) return nada;
  if (valor <= 0 || !(await vendaOnlineLiberada(lojaId))) return nada;
  return { cobraOnline: true, valorCentavos: valor, meios };
}

/* ------------------------------- situação -------------------------------- */

// CHARGEBACK NÃO é "pago" para o cliente: ele contestou no banco. O repasse segue com o estabelecimento até ser revertido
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

/**
 * Verdadeiro só quando não há cobrança nenhuma, de nenhum provedor, que ainda possa ter levado
 * dinheiro. Rodada PENDING conta como "não sei": o Pix pago no último segundo ainda está nela.
 */
export async function nadaFoiCobrado(posse: PosseDoAgendamento): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("customer_payments")
    .select("status")
    .eq("shop_id", posse.lojaId)
    .eq("appointment_id", posse.agendamentoId);
  if (error) throw new Error("SITUACAO_LEITURA_FALHOU");
  return (data ?? []).every((l) => ["FAILED", "EXPIRED", "CANCELLED"].includes(l.status));
}

/**
 * Comprovante do pagamento para quem pagou como CONVIDADO: a loja e a ficha saem do token de posse
 * (nunca do corpo do pedido) e a função do banco (só service_role) confere que o agendamento é de
 * ambas antes de montar o comprovante: o mesmo da conta, sem id do provedor. null: não há comprovante
 * (sem pagamento que recebeu dinheiro, ou agendamento que já não é desta loja e ficha).
 */
export async function comprovanteDoConvidado(posse: PosseDoAgendamento): Promise<unknown | null> {
  const { data, error } = await supabaseAdmin.rpc("brizu_comprovante_do_convidado", {
    _appointment_id: posse.agendamentoId,
    _shop_id: posse.lojaId,
    _client_id: posse.clienteId,
  });
  if (error) throw new Error("COMPROVANTE_LEITURA_FALHOU");
  return data ?? null;
}

/**
 * Até quando o horário DESTE agendamento fica reservado esperando o pagamento
 * (G6, item 8): o payment_hold_until real, gravado com o agendamento. O
 * agendamento é o do token de posse (que a tela escolhe pela chave ?p= da URL),
 * nunca "o último agendamento" do cliente. null quando não há reserva a mostrar:
 * agendamento de outra loja ou cliente, já não pendente ou sem reserva. Uma
 * reserva já vencida volta assim mesmo: a tela diz que o prazo acabou, em vez de
 * prometer uma reserva que não existe mais.
 */
export async function reservaDoHorario(posse: PosseDoAgendamento): Promise<string | null> {
  const { data: ag, error } = await supabaseAdmin
    .from("appointments")
    .select("shop_id, client_id, status, payment_hold_until, cancelled_at, cancellation_reason")
    .eq("id", posse.agendamentoId)
    .maybeSingle();
  if (error) throw new Error("RESERVA_LEITURA_FALHOU");
  if (!ag || ag.shop_id !== posse.lojaId || ag.client_id !== posse.clienteId) return null;
  // solta a reserva vencida, a varredura apaga o prazo: quem recarrega a tela ainda precisa saber
  const liberada =
    ag.status === "canceled" && ag.cancellation_reason === "pagamento_online_nao_concluido";
  if (!liberada && (ag.status !== "pending" || !ag.payment_hold_until)) return null;
  const ate = Date.parse((liberada ? ag.cancelled_at : ag.payment_hold_until) ?? "");
  if (!Number.isFinite(ate)) return null;
  return new Date(ate).toISOString();
}

/* --------------------------------- pagar --------------------------------- */

/**
 * Abre (ou reaproveita) o Checkout do agendamento. "Já pago" vem separado em
 * pago x aguardando (Pix gerado e não compensado): a tela nunca diz "pago" para
 * um Pix ainda pendente.
 */
/**
 * Recusas em que a loja, de fato, não vai cobrar online agora: o cliente é
 * orientado a pagar no local e a reserva do horário é solta. Lista BRANCA:
 * motivo novo ou desconhecido mantém a reserva (a varredura libera o horário se
 * ninguém pagar), nunca solta um horário que ainda pode estar sendo pago.
 */
const RECUSA_DEFINITIVA = new Set<string>([
  "subconta_inativa",
  "sem_meio",
  "termos_pendentes",
  "taxa_invalida",
  "stripe_producao_bloqueada",
]);

function naoVaiCobrarOnline(r: ResultadoCobranca) {
  return (
    r.tipo === "sem_cobranca" || (r.tipo === "indisponivel" && RECUSA_DEFINITIVA.has(r.motivo))
  );
}

/**
 * Abre (ou reaproveita) a cobrança do agendamento. Serve à resposta do
 * agendamento e à nova tentativa pela tela de pagamento: nos dois, uma recusa
 * definitiva solta a reserva do horário, para a varredura não cancelar quem foi
 * orientado a pagar no local.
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
  // Sem conseguir soltar a reserva, não dá para dizer "pague no local": a
  // varredura cancelaria o agendamento. Responde "tente de novo" (a nova
  // tentativa repete a liberação).
  if (naoVaiCobrarOnline(resultado) && !(await soltarReservaSemCobranca(posse))) {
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
 * Chamado na resposta do agendamento recém-criado. A reserva do horário já foi
 * gravada na mesma transação do agendamento (book_appointment_guest_com_reserva,
 * migração 20261124001580) quando a loja pode cobrar online. Loja sem política
 * responde na hora, sem tocar na Stripe; com política, abre a cobrança.
 *
 * Quando a cobrança responde, de forma definitiva, que não vai cobrar online
 * (sinal abaixo do mínimo da Stripe, subconta inativa, sem meio, Stripe
 * bloqueada), a reserva é solta: o cliente foi orientado a pagar no local, e a
 * varredura não pode cancelar esse agendamento. Falha transitória mantém a
 * reserva: a varredura libera o horário se ninguém pagar.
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
  // não dá para saber se a loja cobra: a reserva (se houver) fica, a varredura libera
  if (error) return { tipo: "indisponivel", motivo: "tentar_de_novo" };
  const politica = (conta as { policy_type?: string } | null)?.policy_type ?? "NONE";
  if (politica !== "FULL" && politica !== "DEPOSIT") {
    if (!(await soltarReservaSemCobranca(posse))) {
      return { tipo: "indisponivel", motivo: "tentar_de_novo" };
    }
    return { tipo: "sem_cobranca" };
  }
  // a recusa definitiva solta a reserva dentro de pagarAgendamento
  return pagarAgendamento(posse, stripe);
}

/**
 * Solta a reserva do horário de um agendamento que não vai ser cobrado online
 * (o cliente paga no local), pela RPC brizu_soltar_reserva_sem_cobranca
 * (migração 20261124001580): ela trava a linha do agendamento e só solta se não
 * houver rodada da Stripe aberta, em processamento ou paga, na mesma transação.
 * Não lança: devolve false se não conseguiu (a reserva fica; quem chama não pode
 * dizer ao cliente que ele paga no local).
 */
export async function soltarReservaSemCobranca(posse: PosseDoAgendamento): Promise<boolean> {
  // chamada direta (não guardar o método numa variável: perde o this do cliente);
  // a RPC ainda não está nos tipos gerados
  const { data, error } = await (
    supabaseAdmin.rpc as unknown as (
      nome: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>
  )("brizu_soltar_reserva_sem_cobranca", {
    _appointment_id: posse.agendamentoId,
    _shop_id: posse.lojaId,
    _client_id: posse.clienteId,
  });
  if (error) {
    logger.error("[pagamento-agendamento] reserva sem cobrança não solta", error, {
      agendamento: posse.agendamentoId,
    });
    return false;
  }
  // 'solta' ou 'sem_reserva': nada segura o horário. 'rodada_em_voo' (uma sessão
  // da Stripe ainda pode receber o pagamento) ou qualquer outro retorno: a
  // reserva fica, e quem chama não pode mandar o cliente pagar no local.
  return data === "solta" || data === "sem_reserva";
}
