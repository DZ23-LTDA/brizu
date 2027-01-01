import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type PedidoDeMotivo = {
  titulo: string;
  /** o que acontece, e quem lê o motivo */
  explicacao: string;
  acao: string;
  destrutiva?: boolean;
  confirmar: (motivo: string) => void;
};

/** Ação da plataforma que exige motivo: nada é feito sem ele, e o servidor confere de novo. */
export function PedirMotivo({
  pedido,
  fechar,
}: {
  pedido: PedidoDeMotivo | null;
  fechar: () => void;
}) {
  return (
    <Dialog open={!!pedido} onOpenChange={(aberto) => !aberto && fechar()}>
      <DialogContent>{pedido && <Formulario pedido={pedido} fechar={fechar} />}</DialogContent>
    </Dialog>
  );
}

function Formulario({ pedido, fechar }: { pedido: PedidoDeMotivo; fechar: () => void }) {
  const [motivo, setMotivo] = useState("");
  const pronto = motivo.trim().length >= 3;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pronto) return;
        pedido.confirmar(motivo.trim());
        fechar();
      }}
    >
      <DialogHeader>
        <DialogTitle>{pedido.titulo}</DialogTitle>
        <DialogDescription>{pedido.explicacao}</DialogDescription>
      </DialogHeader>
      <Label htmlFor="motivo-da-plataforma">Motivo (obrigatório)</Label>
      <Input
        id="motivo-da-plataforma"
        value={motivo}
        maxLength={500}
        onChange={(e) => setMotivo(e.target.value)}
      />
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={fechar}>
          Cancelar
        </Button>
        <Button
          type="submit"
          variant={pedido.destrutiva ? "destructive" : "default"}
          disabled={!pronto}
        >
          {pedido.acao}
        </Button>
      </DialogFooter>
    </form>
  );
}
