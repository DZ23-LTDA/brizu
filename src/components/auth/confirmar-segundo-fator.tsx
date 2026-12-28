import { EntradaComSegundoFator } from "@/components/auth/entrada-com-segundo-fator";
import { Dialog, DialogContent } from "@/components/ui/dialog";

/** Pede o segundo fator de novo por cima da tela: o que a pessoa digitou continua lá quando fecha. */
export function ConfirmarSegundoFator({
  aberto,
  onPronto,
  onDesistir,
}: {
  aberto: boolean;
  onPronto: () => void;
  onDesistir: () => void;
}) {
  return (
    <Dialog open={aberto} onOpenChange={(abrir) => !abrir && onDesistir()}>
      <DialogContent>
        <EntradaComSegundoFator onPronto={onPronto} onDesistir={onDesistir} />
      </DialogContent>
    </Dialog>
  );
}
