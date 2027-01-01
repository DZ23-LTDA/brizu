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
import { tirarComissaoDevolvida } from "@/lib/financeiro/comissao-devolvida";
import type { Comissao } from "@/lib/financeiro/comissoes";

/** Tirar a comissão de um serviço devolvido, com motivo. Monte só enquanto aberto. */
export function ServicoDevolvido({
  nome,
  comissao,
  onFechar,
  onMudou,
}: {
  nome: string;
  comissao: Comissao;
  onFechar: () => void;
  /** também depois de uma recusa: a resposta perdida pode ter gravado */
  onMudou: () => void;
}) {
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const paga = comissao.situacao === "paid";

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (enviando) return;
    if (!motivo.trim()) return setErro("Escreva o motivo.");
    setErro(null);
    setEnviando(true);
    const recusa = await tirarComissaoDevolvida(comissao, motivo.trim());
    setEnviando(false);
    onMudou();
    if (recusa) return setErro(recusa);
    toast.success(paga ? "Valor passado para o saldo." : "Comissão tirada.");
    onFechar();
  }

  return (
    <Dialog open onOpenChange={(abrir) => !abrir && !enviando && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>O serviço foi devolvido?</DialogTitle>
          <DialogDescription>
            {paga
              ? `${formatCents(comissao.centavos)} já foram pagos a ${nome}. O valor vira saldo a descontar, junto dos adiantamentos. Nada é descontado sozinho: ao pagar a próxima comissão, você decide quanto.`
              : `${formatCents(comissao.centavos)} de ${nome} deixam de ser pagos. Não dá para desfazer.`}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => void enviar(e)}>
          <div className="space-y-1.5">
            <Label htmlFor="motivo-da-devolucao">Motivo (o profissional vê)</Label>
            <Textarea
              id="motivo-da-devolucao"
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
              {paga ? "Passar para o saldo" : "Tirar comissão"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
