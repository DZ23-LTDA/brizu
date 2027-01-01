import { useId, useRef, useState } from "react";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  desfazerConclusao,
  MOTIVO_MINIMO,
  oQueVolta,
  textoDaRecusa,
  textoDoSucesso,
  verDesfazerConclusao,
  type PreviaDoDesfazer,
} from "@/lib/agenda/desfazer-conclusao";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

const FALHA_AO_VER = "Não foi possível conferir este atendimento.";
const FALHA_AO_DESFAZER =
  "Não foi possível desfazer a conclusão. Confira a conexão e tente de novo.";

/**
 * "Desfazer conclusão" no detalhe do atendimento. Ao abrir, pergunta ao banco se dá e o que volta: quem decide é
 * brizu_desfazer_conclusao (20261124003540), com a mesma regra.
 */
export function DesfazerConclusao({
  appointmentId,
  descricao,
  onDesfeita,
}: {
  appointmentId: string;
  /** "Ana às 14:00 (Corte)": só para a pessoa saber de qual atendimento se trata. */
  descricao: string;
  onDesfeita?: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const campo = useId();
  const [aberto, setAberto] = useState(false);
  const [previa, setPrevia] = useState<PreviaDoDesfazer | null>(null);
  const [recusa, setRecusa] = useState<string | null>(null);
  const [falhou, setFalhou] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  // a resposta de uma abertura anterior não vale para esta
  const vez = useRef(0);
  const motivoValido = motivo.trim().length >= MOTIVO_MINIMO;

  async function conferir() {
    const minha = ++vez.current;
    setPrevia(null);
    setRecusa(null);
    setFalhou(false);
    try {
      const r = await verDesfazerConclusao(appointmentId);
      if (minha !== vez.current) return;
      if (r.ok) setPrevia(r);
      else setRecusa(textoDaRecusa(r));
    } catch (e) {
      logger.error("[conclusão] falha ao conferir o desfazer", resumoDoErro(e));
      if (minha === vez.current) setFalhou(true);
    }
  }

  function abrir() {
    setMotivo("");
    setErro(null);
    setAberto(true);
    void conferir();
  }

  async function confirmar() {
    if (!motivoValido || enviando) return;
    setEnviando(true);
    setErro(null);
    try {
      const r = await desfazerConclusao(appointmentId, motivo.trim());
      if (r.ok) {
        toast.success(textoDoSucesso(r));
        setAberto(false);
        onDesfeita?.();
      } else {
        setErro(textoDaRecusa(r));
      }
    } catch (e) {
      logger.error("[conclusão] desfazer falhou", resumoDoErro(e));
      setErro(FALHA_AO_DESFAZER);
    } finally {
      setEnviando(false);
    }
  }

  return (
    <>
      <Button size="sm" variant="outline" onClick={abrir}>
        Desfazer conclusão
      </Button>
      <AlertDialog
        open={aberto}
        onOpenChange={(abrindo) => {
          if (!abrindo && !enviando) setAberto(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {recusa ? "Não dá para desfazer" : "Desfazer conclusão?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {recusa ?? `${descricao}. O atendimento volta a ficar em aberto.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {falhou && <AvisoDeErro mensagem={FALHA_AO_VER} onTentar={() => void conferir()} />}
          {!previa && !recusa && !falhou && (
            <p role="status" className="text-sm text-muted-foreground">
              Conferindo o atendimento…
            </p>
          )}
          {previa && (
            <div className="grid gap-4 text-sm">
              <ul className="list-disc space-y-1 pl-5">
                {oQueVolta(previa).map((linha) => (
                  <li key={linha}>{linha}</li>
                ))}
              </ul>
              <p className="text-muted-foreground">
                {previa.pesquisa_enviada
                  ? doRamo(
                      "A pesquisa de satisfação já foi enviada ao cliente. Ele não recebe aviso desta mudança.",
                    )
                  : doRamo("O cliente não recebe aviso desta mudança.")}
              </p>
              <div className="grid gap-1.5">
                <Label htmlFor={campo}>Motivo (obrigatório)</Label>
                <Textarea
                  id={campo}
                  value={motivo}
                  maxLength={500}
                  disabled={enviando}
                  onChange={(e) => setMotivo(e.target.value)}
                  placeholder="Ex.: concluí o atendimento errado."
                />
              </div>
              {erro && (
                <p role="alert" className="text-destructive">
                  {erro}
                </p>
              )}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={enviando}>
              {recusa ? "Entendi" : "Voltar"}
            </AlertDialogCancel>
            {previa && (
              <Button
                variant="destructive"
                disabled={!motivoValido || enviando}
                onClick={() => void confirmar()}
              >
                {enviando ? "Desfazendo…" : "Confirmar e desfazer"}
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
