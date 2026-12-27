import { useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { sendPostServiceSurvey } from "@/lib/barber-notifications.functions";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { desfechoDoPedido, textoDoErroDoPedido } from "@/lib/agenda/pedir-avaliacao-de-novo";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/**
 * Pedido de avaliação no detalhe do atendimento CONCLUÍDO. Todo papel que vê o detalhe lê "Pedido de
 * avaliação em [data]" (verdadeiro para o enviado e para o de entrega incerta). Só a gestão (dona,
 * administrador, gerente) tem o botão "Pedir avaliação de novo", com a confirmação avisando que o
 * cliente pode já ter recebido; o servidor também recusa quem não é da gestão.
 */
export function PedidoDeAvaliacao({
  appointmentId,
  status,
  pedidoEm,
  podePedirDeNovo,
  fuso,
  onPedido,
}: {
  appointmentId: string;
  status: string;
  /** survey_sent_at: quando o pedido foi marcado (nulo: ainda não houve) */
  pedidoEm: string | null | undefined;
  podePedirDeNovo: boolean;
  fuso: string;
  /** o pedido mudou a marca: a tela relê o atendimento */
  onPedido?: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const pedir = useServerFn(sendPostServiceSurvey);
  const [confirmando, setConfirmando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  // clique duplo: o segundo clique no mesmo instante não manda de novo
  const emAndamento = useRef(false);

  if (status !== "completed" || !pedidoEm) return null;

  async function pedirDeNovo() {
    if (emAndamento.current) return;
    emAndamento.current = true;
    setEnviando(true);
    try {
      const resposta = await pedir({ data: { appointmentId, reenviar: true } });
      const desfecho = desfechoDoPedido(resposta as { sent?: boolean; skipped?: string });
      if (desfecho.tipo === "enviado") toast.success(doRamo(desfecho.texto));
      else if (desfecho.tipo === "incerto") toast.warning(doRamo(desfecho.texto));
      else toast.error(doRamo(desfecho.texto));
    } catch (erro) {
      toast.error(textoDoErroDoPedido(erro));
    } finally {
      emAndamento.current = false;
      setEnviando(false);
      setConfirmando(false);
    }
    // sempre: mesmo no erro, a resposta pode ter se perdido com o pedido já feito
    onPedido?.();
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted-foreground">
        Pedido de avaliação em {formatDateBR(pedidoEm, fuso)} às {formatTimeBR(pedidoEm, fuso)}
      </span>
      {podePedirDeNovo ? (
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={enviando}
            onClick={() => setConfirmando(true)}
          >
            Pedir avaliação de novo
          </Button>
          <AlertDialog
            open={confirmando}
            onOpenChange={(aberto) => !enviando && setConfirmando(aberto)}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Pedir a avaliação de novo?</AlertDialogTitle>
                <AlertDialogDescription>
                  {doRamo(
                    "O cliente pode já ter recebido o pedido de avaliação. Se pedir de novo, ele recebe outra mensagem.",
                  )}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={enviando}>Não pedir</AlertDialogCancel>
                <AlertDialogAction
                  disabled={enviando}
                  onClick={(e) => {
                    e.preventDefault();
                    void pedirDeNovo();
                  }}
                >
                  {enviando ? "Pedindo..." : "Pedir de novo"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      ) : null}
    </div>
  );
}
