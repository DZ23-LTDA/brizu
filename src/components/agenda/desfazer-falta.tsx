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
import { desfazerFalta } from "@/lib/financeiro/revenue-protection.functions";
import { MOTIVO_MINIMO_DESFAZER, mensagemDoDesfazer } from "@/lib/desfazer-falta";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/**
 * "Desfazer falta" no detalhe do atendimento (Agenda). Só a dona ou a gerência
 * consegue: quem decide é o banco (brizu_desfazer_falta); a tela só pede o motivo,
 * que é obrigatório, e mostra a resposta. Recepção vê a recusa explicada.
 */
export function DesfazerFalta({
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
  const desfazer = useServerFn(desfazerFalta);
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [enviando, setEnviando] = useState(false);
  const motivoValido = motivo.trim().length >= MOTIVO_MINIMO_DESFAZER;

  async function confirmar() {
    if (!motivoValido || enviando) return;
    setEnviando(true);
    try {
      const r = await desfazer({ data: { appointmentId, motivo: motivo.trim() } });
      const { ok, texto } = mensagemDoDesfazer(r);
      if (ok) {
        toast.success(texto);
        setAberto(false);
        setMotivo("");
        onDesfeita?.();
      } else {
        toast.error(texto);
      }
    } catch (e) {
      logger.error("[falta] desfazer falhou", resumoDoErro(e));
      toast.error("Não foi possível desfazer a falta. Confira a conexão e tente de novo.");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setAberto(true)}>
        Desfazer falta
      </Button>
      <AlertDialog
        open={aberto}
        onOpenChange={(abrir) => {
          if (!abrir && !enviando) setAberto(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Desfazer falta?</AlertDialogTitle>
            <AlertDialogDescription>
              {descricao}. O atendimento volta ao status de antes da falta e a falta não será
              cobrada. Só a dona ou a gerência pode desfazer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor={`motivo-desfazer-${appointmentId}`}>Motivo (obrigatório)</Label>
            <Textarea
              id={`motivo-desfazer-${appointmentId}`}
              value={motivo}
              maxLength={500}
              onChange={(e) => setMotivo(e.target.value)}
              placeholder={doRamo(
                "Ex.: o cliente estava no estabelecimento, a falta foi marcada por engano.",
              )}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={enviando}>Voltar</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={!motivoValido || enviando}
              onClick={() => void confirmar()}
            >
              Confirmar desfazer falta
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
