import { toast } from "sonner";
import { TEXTOS_DO_PAGO } from "@/lib/financeiro/pago-no-cancelamento";
import { TEXTOS_DO_ONLINE } from "@/lib/financeiro/textos-do-pago-online";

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

/**
 * O banco cancela junto a comanda que só tem o serviço do atendimento (20261124003149). Com outros itens
 * ela fica aberta, e quem cancelou ou marcou a falta precisa saber.
 */
export function avisarComandaAberta(r: object) {
  if ("comandaAberta" in r && r.comandaAberta === true)
    toast.warning(TEXTOS_DO_ONLINE.comandaContinuaAberta);
}
