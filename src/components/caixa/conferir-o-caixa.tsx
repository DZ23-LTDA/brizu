import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { CampoDaContagem } from "@/components/caixa/contagem-do-caixa";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatCents } from "@/lib/comum/format";
import { conferirCaixa } from "@/lib/financeiro/caixa-acoes";
import { contadoDoCampo } from "@/lib/financeiro/dinheiro";

/** A contagem de quem recebeu o caixa, uma vez só. O valor de quem passou não aparece antes dela. */
export function ConferirOCaixa({
  sessaoId,
  onFechar,
  onMudou,
}: {
  sessaoId: string;
  onFechar: () => void;
  onMudou: () => void;
}) {
  const [valor, setValor] = useState("");
  const [diferente, setDiferente] = useState<{ contado: number; esperado: number } | null>(null);
  const [enviando, setEnviando] = useState(false);
  const contado = contadoDoCampo(valor);

  function sair() {
    onFechar();
    onMudou();
  }

  async function conferir() {
    if (contado === null) return;
    setEnviando(true);
    const r = await conferirCaixa(sessaoId, contado);
    setEnviando(false);
    if (!r.ok) {
      if (!r.atualizar) {
        toast.error(r.mensagem);
        return;
      }
      toast.error(`${r.mensagem} Confira a lista antes de tentar de novo.`);
      return sair();
    }
    if (r.esperadoCents !== null && r.esperadoCents !== contado)
      return setDiferente({ contado, esperado: r.esperadoCents });
    toast.success("Conferido.");
    sair();
  }

  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (v || enviando) return;
        if (diferente) sair();
        else onFechar();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Conferir o caixa</DialogTitle>
          <DialogDescription>
            Conte o dinheiro do caixa e digite o valor. O esperado aparece depois.
          </DialogDescription>
        </DialogHeader>
        <CampoDaContagem valor={valor} onValor={setValor} travado={diferente !== null} />
        <div aria-live="polite" className="text-sm">
          {diferente && (
            <p>
              Você contou {formatCents(diferente.contado)}; o esperado era{" "}
              {formatCents(diferente.esperado)}. Os dois valores ficaram registrados para a gestão.
            </p>
          )}
        </div>
        <DialogFooter>
          {diferente ? (
            <Button onClick={sair}>Entendi</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onFechar} disabled={enviando}>
                Cancelar
              </Button>
              <Button onClick={conferir} disabled={enviando || contado === null}>
                {enviando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Conferir
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
