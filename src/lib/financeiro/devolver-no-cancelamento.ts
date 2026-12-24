import { toast } from "sonner";
import { TEXTOS_DO_PAGO } from "@/lib/financeiro/pago-no-cancelamento";
import { paymentsClient } from "@/lib/financeiro/payments-api";

/** O que a dona escolheu na caixa de cancelar: devolver ESTE valor, o que ela leu. */
export type Devolucao = { pagamentoId: string; saldoCentavos: number };

/** "feito": cancelou agora; "repetido": já estava cancelado; "recusado": não cancelou. */
export type DesfechoDoCancelamento = "feito" | "repetido" | "recusado";

/**
 * Cancela PRIMEIRO e só depois devolve, pela rota de estorno que já existe: se a devolução
 * falhar, o botão Estornar continua no atendimento; o contrário deixaria um atendimento em
 * pé com o dinheiro devolvido. Atendimento que outra pessoa já tinha cancelado não devolve:
 * ela pode ter escolhido manter o valor.
 */
export async function cancelarComDevolucao(
  cancelar: () => Promise<DesfechoDoCancelamento>,
  devolucao: Devolucao | null,
): Promise<void> {
  if (!devolucao) {
    await cancelar();
    return;
  }
  let desfecho: DesfechoDoCancelamento;
  try {
    desfecho = await cancelar();
  } catch {
    // sem resposta não se sabe se cancelou: não devolve às cegas
    toast.error(TEXTOS_DO_PAGO.cancelamentoIncerto);
    return;
  }
  if (desfecho === "repetido") toast.warning(TEXTOS_DO_PAGO.jaEstavaCancelado);
  // só um cancelamento feito AGORA devolve; qualquer outro desfecho para aqui
  if (desfecho !== "feito") return;
  try {
    const r = await paymentsClient.requestRefund(
      devolucao.pagamentoId,
      devolucao.saldoCentavos,
      `estorno-${crypto.randomUUID()}`,
    );
    toast.success(
      r.status === "REFUNDED" ? TEXTOS_DO_PAGO.devolvido : TEXTOS_DO_PAGO.devolucaoPedida,
    );
  } catch {
    toast.error(TEXTOS_DO_PAGO.devolucaoFalhou);
  }
}
