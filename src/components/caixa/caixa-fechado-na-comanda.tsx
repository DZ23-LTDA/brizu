import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Antes de receber dinheiro com o caixa fechado. Fechar a comanda continua possível: o cliente está esperando. */
export function CaixaFechadoNaComanda({
  onVoltar,
  onAbrir,
  onSeguir,
}: {
  onVoltar: () => void;
  onAbrir: () => void;
  onSeguir: () => void;
}) {
  return (
    <Dialog open onOpenChange={(v) => !v && onVoltar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>O caixa está fechado</DialogTitle>
          <DialogDescription>
            Este dinheiro não vai entrar na conferência do caixa.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onSeguir}>
            Fechar assim mesmo
          </Button>
          <Button onClick={onAbrir}>Abrir o caixa</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
