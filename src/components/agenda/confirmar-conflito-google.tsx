import { useRef } from "react";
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
import { MENSAGEM_CONFLITO_GOOGLE } from "@/lib/agenda-acoes";

/**
 * Aviso de conflito com a agenda do Google do profissional (decisão E1, migração
 * 20261124002320). O banco recusa com `conflito_google` quando o horário bate com um
 * compromisso do Google e a equipe ainda não confirmou; aqui a equipe decide marcar
 * (ou mover) por cima. Só a equipe confirma: a Sofia nunca passa por esta tela.
 */
export function ConfirmarConflitoGoogle({
  aberto,
  acao,
  onCancelar,
  onConfirmar,
}: {
  aberto: boolean;
  /** "marcar" no agendamento rápido, "mover" no arrastar da agenda. */
  acao: "marcar" | "mover";
  onCancelar: () => void;
  onConfirmar: () => void;
}) {
  // o botão de confirmar do Radix também FECHA o diálogo: esse fechamento não é um
  // cancelamento (senão a grade recarregava junto com o movimento confirmado)
  const confirmouRef = useRef(false);
  return (
    <AlertDialog
      open={aberto}
      onOpenChange={(abrir) => {
        if (abrir) return;
        if (confirmouRef.current) {
          confirmouRef.current = false;
          return;
        }
        onCancelar();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {acao === "marcar" ? "Marcar mesmo assim?" : "Mover mesmo assim?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {MENSAGEM_CONFLITO_GOOGLE} Confira com o profissional antes: o compromisso do Google
            continua lá.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Voltar</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              confirmouRef.current = true;
              onConfirmar();
            }}
          >
            {acao === "marcar" ? "Marcar mesmo assim" : "Mover mesmo assim"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
