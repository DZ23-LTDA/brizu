import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";

import { CampoDeReais } from "@/components/campo-de-reais";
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
import { formatCents } from "@/lib/comum/format";
import { centavosDoCampo, centavosParaTexto } from "@/lib/financeiro/dinheiro";
import { descontoProposto, type PagamentoComAdiantamento } from "@/lib/financeiro/adiantamentos";

/** Pagar comissão a quem tem adiantamento em aberto: o desconto vem inteiro, e a dona pode diminuir. Monte só enquanto aberto. */
export function PagarComAdiantamento({
  pagamento: p,
  onFechar,
  onPagar,
}: {
  pagamento: PagamentoComAdiantamento;
  onFechar: () => void;
  /** quem chama registra, avisa e fecha */
  onPagar: (desconto: number) => Promise<void>;
}) {
  const maximo = descontoProposto(p.saldo, p.total);
  const [texto, setTexto] = useState(centavosParaTexto(maximo));
  const [enviando, setEnviando] = useState(false);
  // vazio é nenhum desconto
  const lido = centavosDoCampo(texto) ?? 0;
  const desconto = lido >= 0 && lido <= maximo ? lido : null;

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (enviando || desconto === null) return;
    setEnviando(true);
    await onPagar(desconto);
  }

  const linha = "flex justify-between gap-3";
  return (
    <Dialog open onOpenChange={(abrir) => !abrir && !enviando && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Pagar {p.nome}</DialogTitle>
          <DialogDescription>
            {p.quantidade === 1 ? "1 comissão vai" : `${p.quantidade} comissões vão`} constar como
            paga{p.quantidade === 1 ? "" : "s"} pelo valor cheio.{p.avisos}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => void enviar(e)}>
          <div className="space-y-1.5">
            <Label htmlFor="desconto-do-adiantamento">Descontar do adiantamento (R$)</Label>
            <CampoDeReais
              id="desconto-do-adiantamento"
              value={texto}
              onValueChange={setTexto}
              maxCentavos={maximo}
              disabled={enviando}
            />
          </div>
          <dl className="space-y-1 text-sm tabular-nums">
            <div className={linha}>
              <dt>Comissões</dt>
              <dd>{formatCents(p.total)}</dd>
            </div>
            <div className={linha}>
              <dt>Desconto do adiantamento</dt>
              <dd>{desconto === null ? "—" : formatCents(desconto)}</dd>
            </div>
            <div className={`${linha} border-t pt-1 text-base font-semibold`}>
              <dt>A entregar</dt>
              <dd>{desconto === null ? "—" : formatCents(p.total - desconto)}</dd>
            </div>
            <div className={`${linha} text-muted-foreground`}>
              <dt>Adiantamento que fica para a próxima</dt>
              <dd>{desconto === null ? "—" : formatCents(p.saldo - desconto)}</dd>
            </div>
          </dl>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={enviando} onClick={onFechar}>
              Voltar
            </Button>
            <Button type="submit" disabled={enviando || desconto === null} aria-busy={enviando}>
              {enviando ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : null}
              Registrar pagamento
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
