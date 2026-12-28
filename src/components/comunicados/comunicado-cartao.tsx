import { AlertTriangle, FileText, Info, Wrench } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  quandoDoComunicado,
  ROTULO_DO_TIPO,
  type Comunicado,
  type TipoDeComunicado,
} from "@/lib/comum/comunicado";

const APARENCIA: Record<TipoDeComunicado, { icone: typeof Info; classe: string }> = {
  parada: { icone: AlertTriangle, classe: "border-destructive/50 bg-destructive/10" },
  manutencao: { icone: Wrench, classe: "border-border bg-muted" },
  contrato: { icone: FileText, classe: "border-primary/50 bg-primary/5" },
  novidade: { icone: Info, classe: "border-border bg-card" },
};

/** Um comunicado, do jeito que o painel mostra. A prévia da plataforma usa este mesmo componente. */
export function ComunicadoCartao({
  comunicado,
  fuso,
  observacao,
  acao,
}: {
  comunicado: Omit<Comunicado, "id">;
  fuso: string;
  observacao?: ReactNode;
  acao?: ReactNode;
}) {
  const { icone: Icone, classe } = APARENCIA[comunicado.tipo];
  const quando = quandoDoComunicado(comunicado, fuso);
  return (
    // a largura que vale é a do lugar, não a da janela: a prévia de celular aparece dentro de uma tela larga
    <div className="@container">
      <article
        className={cn(
          "flex flex-col gap-3 rounded-lg border p-4 @2xl:flex-row @2xl:items-start @2xl:justify-between",
          classe,
        )}
      >
        <div className="flex min-w-0 items-start gap-3">
          <Icone className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 space-y-1 text-sm">
            <p className="break-words font-semibold">
              {ROTULO_DO_TIPO[comunicado.tipo]}: {comunicado.titulo}
            </p>
            <p className="whitespace-pre-line break-words">{comunicado.texto}</p>
            {quando && <p className="font-medium">{quando}</p>}
            {observacao && <div className="text-muted-foreground">{observacao}</div>}
          </div>
        </div>
        {acao && <div className="shrink-0">{acao}</div>}
      </article>
    </div>
  );
}
