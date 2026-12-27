import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { desfazerChegada } from "@/lib/agenda-v2.functions";
import { MOTIVO_MINIMO_DESFAZER_CHEGADA, mensagemDoDesfazerChegada } from "@/lib/agenda-acoes";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/**
 * "Desfazer chegada" no detalhe do atendimento (Agenda): para um "Chegou" registrado por
 * engano (ou um check-in pelo QR de quem não veio). Só a dona ou a gerência consegue:
 * quem decide é o banco (brizu_desfazer_chegada); a tela pede o motivo, obrigatório.
 */
export function DesfazerChegada({
  appointmentId,
  descricao,
  onDesfeita,
}: {
  appointmentId: string;
  /** "Ana às 14:00 (Corte)" — só para a pessoa saber de qual atendimento se trata. */
  descricao: string;
  onDesfeita?: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const desfazer = useServerFn(desfazerChegada);
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [enviando, setEnviando] = useState(false);
  const motivoValido = motivo.trim().length >= MOTIVO_MINIMO_DESFAZER_CHEGADA;

  async function confirmar() {
    if (!motivoValido || enviando) return;
    setEnviando(true);
    try {
      const r = await desfazer({ data: { appointmentId, motivo: motivo.trim() } });
      const { ok, texto } = mensagemDoDesfazerChegada(r);
      if (ok) {
        toast.success(texto);
        setAberto(false);
        setMotivo("");
        onDesfeita?.();
      } else {
        toast.error(texto);
      }
    } catch (e) {
      logger.error("[chegada] desfazer falhou", resumoDoErro(e));
      toast.error("Não foi possível desfazer a chegada. Confira a conexão e tente de novo.");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setAberto(true)}>
        Desfazer chegada
      </Button>
      <AlertDialog
        open={aberto}
        onOpenChange={(abrir) => {
          if (!abrir && !enviando) setAberto(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Desfazer chegada?</AlertDialogTitle>
            <AlertDialogDescription>
              {descricao}. A chegada registrada sai e o atendimento volta a poder ser marcado como
              falta. Só a dona ou a gerência pode desfazer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor={`motivo-chegada-${appointmentId}`}>Motivo (obrigatório)</Label>
            <Textarea
              id={`motivo-chegada-${appointmentId}`}
              value={motivo}
              maxLength={500}
              onChange={(e) => setMotivo(e.target.value)}
              placeholder={doRamo("Ex.: o 'Chegou' foi marcado no cliente errado.")}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={enviando}>Voltar</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={!motivoValido || enviando}
              onClick={() => void confirmar()}
            >
              Confirmar desfazer chegada
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
