import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { nomeOu, type Turno } from "@/lib/financeiro/turnos-do-caixa";

/** Antes de fechar um caixa recebido e não conferido. Fechar continua possível: o caixa não pode ficar preso. */
export function FecharSemConferir({
  turno,
  podeConferir,
  onVoltar,
  onConferir,
  onSeguir,
}: {
  turno: Turno;
  podeConferir: boolean;
  onVoltar: () => void;
  onConferir: () => void;
  onSeguir: () => void;
}) {
  return (
    <Dialog open onOpenChange={(v) => !v && onVoltar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Fechar caixa</DialogTitle>
          <DialogDescription>
            {turno.meu
              ? "Você ainda não conferiu o dinheiro que recebeu. Confira antes, para saber se a diferença veio da passagem."
              : `Falta ${nomeOu(turno.de_quem)} conferir o dinheiro.`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onSeguir}>
            Fechar assim mesmo
          </Button>
          {podeConferir && <Button onClick={onConferir}>Conferir agora</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
