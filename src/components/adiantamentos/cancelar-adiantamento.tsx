import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatCents } from "@/lib/comum/format";
import {
  cancelarAdiantamento,
  TEXTOS_DO_ADIANTAMENTO,
  type Adiantamento,
} from "@/lib/financeiro/adiantamentos";

/** Cancelar um adiantamento, com motivo. Monte só enquanto aberto. */
export function CancelarAdiantamento({
  nome,
  adiantamento,
  onFechar,
  onMudou,
}: {
  nome: string;
  adiantamento: Adiantamento;
  onFechar: () => void;
  onMudou: () => void;
}) {
  const devolvida = adiantamento.forma === "comissao";
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (enviando) return;
    if (!motivo.trim()) return setErro("Escreva o motivo.");
    setErro(null);
    setEnviando(true);
    const recusa = await cancelarAdiantamento(adiantamento.id, motivo.trim());
    setEnviando(false);
    onMudou();
    if (recusa) return setErro(recusa);
    toast.success(devolvida ? "Saldo cancelado." : "Adiantamento cancelado.");
    onFechar();
  }

  return (
    <Dialog open onOpenChange={(abrir) => !abrir && !enviando && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cancelar este {devolvida ? "saldo" : "adiantamento"}?</DialogTitle>
          <DialogDescription>
            {formatCents(adiantamento.valor_cents)} de {nome}.{" "}
            {devolvida
              ? TEXTOS_DO_ADIANTAMENTO.comissaoFica
              : adiantamento.forma === "cash"
                ? TEXTOS_DO_ADIANTAMENTO.volta
                : TEXTOS_DO_ADIANTAMENTO.voltaPorFora}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => void enviar(e)}>
          <div className="space-y-1.5">
            <Label htmlFor="motivo-do-adiantamento">Motivo (o profissional vê)</Label>
            <Textarea
              id="motivo-do-adiantamento"
              value={motivo}
              maxLength={300}
              disabled={enviando}
              onChange={(e) => setMotivo(e.target.value)}
            />
          </div>
          {erro ? (
            <p role="alert" className="text-sm text-destructive">
              {erro}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={enviando} onClick={onFechar}>
              Voltar
            </Button>
            <Button type="submit" variant="destructive" disabled={enviando} aria-busy={enviando}>
              {enviando ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : null}
              Cancelar {devolvida ? "saldo" : "adiantamento"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
