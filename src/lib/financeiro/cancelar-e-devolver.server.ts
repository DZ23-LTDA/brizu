import type { Devolucao, SituacaoDaDevolucao } from "@/lib/financeiro/devolver-no-cancelamento";
import { logger } from "@/lib/infra/logger";

/**
 * Pede à Stripe a devolução que brizu_cancelar_e_devolver (20261124003156) já reservou junto com o
 * cancelamento. A chave é a MESMA que o banco grava (`<pagamento>:cancelamento:<atendimento>:<pagamento>`,
 * com o prefixo posto por estornoStripe): cai na mesma reserva e não devolve duas vezes. Sem resposta, a
 * reserva fica aberta e a varredura conclui (conciliarReservasAbertas).
 */
export async function devolverDoCancelado(
  alvo: { shopId: string; appointmentId: string; userId: string },
  devolucao: Devolucao,
): Promise<SituacaoDaDevolucao> {
  try {
    const { requestRefund } = await import("@/lib/financeiro/payments.server");
    const r = await requestRefund(devolucao.pagamentoId, devolucao.saldoCentavos, {
      chave: `cancelamento:${alvo.appointmentId}:${devolucao.pagamentoId}`,
      requestedBy: alvo.userId,
    });
    return r.status === "REFUNDED" ? "devolvida" : "pedida";
  } catch (e) {
    logger.error("[cancelar] atendimento cancelado e devolução não confirmada", e, {
      shopId: alvo.shopId,
      appointmentId: alvo.appointmentId,
      pagamentoId: devolucao.pagamentoId,
    });
    return "falhou";
  }
}
