import { useState, type FormEvent, type ReactNode } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FORMAS_DO_BALCAO } from "@/lib/financeiro/formas-de-pagamento";
import { TEXTOS_DA_GORJETA } from "@/lib/financeiro/gorjetas";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";

/** Confirma um valor que sai, com a forma escolhida pela pessoa: nenhuma vem marcada. Monte só enquanto aberto. */
export function DialogoDaForma({
  titulo,
  descricao,
  rotuloConfirmar,
  onFechar,
  onConfirmar,
}: {
  titulo: string;
  descricao: ReactNode;
  rotuloConfirmar: string;
  onFechar: () => void;
  /** devolve a frase da recusa, que aparece na janela; nulo quando deu certo */
  onConfirmar: (forma: string) => Promise<string | null>;
}) {
  const [forma, setForma] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (enviando) return;
    if (!forma) return setErro("Escolha a forma.");
    setErro(null);
    setEnviando(true);
    const recusa = await onConfirmar(forma);
    setEnviando(false);
    if (recusa) return setErro(recusa);
    onFechar();
  }

  return (
    <Dialog open onOpenChange={(abrir) => !abrir && !enviando && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{titulo}</DialogTitle>
          <DialogDescription>{descricao}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => void enviar(e)}>
          <fieldset disabled={enviando}>
            <legend className="mb-2 text-sm font-medium">Forma</legend>
            <div className="grid grid-cols-2 gap-x-4">
              {FORMAS_DO_BALCAO.map((f) => (
                <label key={f} className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="forma-da-gorjeta"
                    value={f}
                    checked={forma === f}
                    onChange={() => setForma(f)}
                    className="h-4 w-4 accent-primary"
                  />
                  {rotuloMetodoPagamento(f)}
                </label>
              ))}
            </div>
          </fieldset>
          {forma ? (
            <p className="text-xs text-muted-foreground">
              {forma === "cash" ? TEXTOS_DA_GORJETA.dinheiro : TEXTOS_DA_GORJETA.outras}
            </p>
          ) : null}
          {erro ? (
            <p role="alert" className="text-sm text-destructive">
              {erro}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={enviando} onClick={onFechar}>
              Voltar
            </Button>
            <Button type="submit" disabled={enviando} aria-busy={enviando}>
              {enviando ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : null}
              {rotuloConfirmar}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
