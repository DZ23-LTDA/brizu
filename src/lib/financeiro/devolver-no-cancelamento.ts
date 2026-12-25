import { toast } from "sonner";
import { TEXTOS_DO_PAGO } from "@/lib/financeiro/pago-no-cancelamento";

/** O que a dona escolheu na caixa de cancelar: devolver ESTE valor, o que ela leu. */
export type Devolucao = { pagamentoId: string; saldoCentavos: number };

/** "pedida": a Stripe ainda não confirmou; "falhou": cancelou, e a devolução não foi confirmada. */
export type SituacaoDaDevolucao = "devolvida" | "pedida" | "falhou";

/** O que a tela precisa da resposta de setAppointmentStatusServer. */
export type RespostaDoCancelamento =
  | { ok: false }
  | { ok: true; idempotentHit: boolean; devolucao?: SituacaoDaDevolucao };

/**
 * Um pedido só: o servidor cancela e devolve (cancelar-e-devolver.server.ts), então fechar a aba no
 * meio não perde a devolução. Aqui fica só o que dizer. Atendimento que outra pessoa já tinha
 * cancelado não devolve: ela pode ter escolhido manter o valor.
 */
export async function cancelarComDevolucao(
  cancelar: () => Promise<RespostaDoCancelamento>,
  devolucao: Devolucao | null,
): Promise<void> {
  if (!devolucao) {
    await cancelar();
    return;
  }
  let r: RespostaDoCancelamento;
  try {
    r = await cancelar();
  } catch {
    // sem resposta não se sabe o que o servidor fez: ele pode ter cancelado e devolvido
    toast.error(TEXTOS_DO_PAGO.cancelamentoIncerto);
    return;
  }
  if (!r.ok) return;
  if (r.idempotentHit) toast.warning(TEXTOS_DO_PAGO.jaEstavaCancelado);
  else if (r.devolucao === "devolvida") toast.success(TEXTOS_DO_PAGO.devolvido);
  else if (r.devolucao === "pedida") toast.success(TEXTOS_DO_PAGO.devolucaoPedida);
  else toast.error(TEXTOS_DO_PAGO.devolucaoFalhou);
}
