import type { ReactNode } from "react";
import { ShieldCheck } from "lucide-react";

import { Card } from "@/components/ui/card";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** A página de uma tarefa só, das telas de entrada e de recuperação da conta. */
export function Moldura({
  titulo,
  texto,
  children,
}: {
  titulo: string;
  texto?: string;
  children?: ReactNode;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md space-y-5 p-6 sm:p-8">
        <div>
          <ShieldCheck className="h-9 w-9 text-gold-ink" aria-hidden="true" />
          <h1 className="mt-3 text-xl font-bold">{titulo}</h1>
          {texto && <p className="mt-2 text-sm text-muted-foreground">{texto}</p>}
        </div>
        {children}
      </Card>
    </main>
  );
}

/** O mesmo conteúdo dentro de um diálogo. */
export function MolduraNoDialogo({
  titulo,
  texto,
  children,
}: {
  titulo: string;
  texto?: string;
  children?: ReactNode;
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{titulo}</DialogTitle>
        <DialogDescription>{texto}</DialogDescription>
      </DialogHeader>
      {children}
    </>
  );
}
