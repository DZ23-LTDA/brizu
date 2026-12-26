import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import type { Devolucao, SituacaoDaDevolucao } from "@/lib/financeiro/devolver-no-cancelamento";
import { logger } from "@/lib/infra/logger";
import { pagoComSaldo } from "@/lib/financeiro/pago-no-cancelamento.server";

/**
 * Segunda metade de "Cancelar e devolver", no MESMO pedido que cancelou: fechar a aba não perde a
 * devolução. Quem chama já conferiu a dona principal e acabou de cancelar. O pagamento tem de ser o
 * deste atendimento, nunca o id que o navegador mandou sem conferir. A chave é do atendimento com o
 * pagamento: pedido repetido cai na mesma reserva e não devolve duas vezes. Falha não desfaz o
 * cancelamento: fica no log com o atendimento, e o botão Estornar continua lá.
 * Residual: o servidor cair entre o cancelamento e a reserva do estorno.
 */
export async function devolverDoCancelado(
  admin: SupabaseClient<Database>,
  alvo: { shopId: string; appointmentId: string; userId: string },
  devolucao: Devolucao,
): Promise<SituacaoDaDevolucao> {
  try {
    const pago = await pagoComSaldo(admin, alvo.shopId, alvo.appointmentId);
    if (pago?.id !== devolucao.pagamentoId) throw new Error("PAYMENT_NOT_REFUNDABLE");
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
