import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export const LIMITE_DO_TEXTO = 300;
/** o mesmo teto da rotina do banco */
export const MAXIMO_CENTAVOS = 10_000_000;

export function Janela({
  titulo,
  descricao,
  erro,
  ocupado,
  onFechar,
  acoes,
  children,
}: {
  titulo: string;
  descricao: string;
  erro: string | null;
  ocupado: boolean;
  onFechar: () => void;
  acoes: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(aberto) => !aberto && !ocupado && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{titulo}</DialogTitle>
          <DialogDescription>{descricao}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">{children}</div>
        {erro && (
          <p role="alert" className="text-sm text-destructive">
            {erro}
          </p>
        )}
        <DialogFooter>
          {ocupado && <Loader2 className="h-4 w-4 animate-spin self-center" />}
          {acoes}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
