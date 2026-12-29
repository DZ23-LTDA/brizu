import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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

export type PedidoDeAto = {
  titulo: string;
  explicacao: string;
  acao: string;
  rotuloDoTexto: string;
  /** 0: o texto é opcional */
  minimo: number;
  destrutivo?: boolean;
  /** presente: a tela pergunta se o perfil também para de receber agendamento novo */
  bloqueioInicial?: boolean;
  confirmar: (texto: string, bloquear: boolean) => void;
};

/** Ato da plataforma sobre um perfil: diz o que acontece e exige o texto quando o banco exige. */
export function AtoComTexto({
  pedido,
  fechar,
}: {
  pedido: PedidoDeAto | null;
  fechar: () => void;
}) {
  return (
    <Dialog open={!!pedido} onOpenChange={(aberto) => !aberto && fechar()}>
      <DialogContent>{pedido && <Formulario pedido={pedido} fechar={fechar} />}</DialogContent>
    </Dialog>
  );
}

function Formulario({ pedido, fechar }: { pedido: PedidoDeAto; fechar: () => void }) {
  const [texto, setTexto] = useState("");
  const [bloquear, setBloquear] = useState(pedido.bloqueioInicial ?? false);
  const id = useId();
  const pronto = texto.trim().length >= pedido.minimo;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pronto) return;
        pedido.confirmar(texto.trim(), bloquear);
        fechar();
      }}
    >
      <DialogHeader>
        <DialogTitle>{pedido.titulo}</DialogTitle>
        <DialogDescription>{pedido.explicacao}</DialogDescription>
      </DialogHeader>
      <Label htmlFor={`${id}-texto`}>{pedido.rotuloDoTexto}</Label>
      <Textarea
        id={`${id}-texto`}
        value={texto}
        maxLength={1000}
        rows={4}
        aria-describedby={`${id}-regra`}
        onChange={(e) => setTexto(e.target.value)}
      />
      <p id={`${id}-regra`} className="text-xs text-muted-foreground">
        {pedido.minimo > 0 ? `Obrigatório: pelo menos ${pedido.minimo} caracteres.` : "Opcional."}
      </p>
      {pedido.bloqueioInicial !== undefined ? (
        <div className="flex min-h-11 items-center gap-3">
          <Checkbox
            id={`${id}-bloquear`}
            checked={bloquear}
            onCheckedChange={(v) => setBloquear(v === true)}
          />
          <Label
            htmlFor={`${id}-bloquear`}
            className="flex min-h-11 items-center font-normal leading-snug"
          >
            Também parar de receber agendamento novo pelo site. O que já está marcado continua.
          </Label>
        </div>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={fechar}>
          Cancelar
        </Button>
        <Button
          type="submit"
          variant={pedido.destrutivo ? "destructive" : "default"}
          disabled={!pronto}
        >
          {pedido.acao}
        </Button>
      </DialogFooter>
    </form>
  );
}
