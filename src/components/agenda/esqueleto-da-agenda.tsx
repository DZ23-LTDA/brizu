import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

type Formato = "lista" | "dia" | "semana" | "mes" | "situacao";

/** Barra cinza que não pulsa para quem pede menos movimento. */
function Barra({ className }: { className: string }) {
  return <Skeleton className={cn("motion-reduce:animate-none", className)} />;
}

const vezes = (n: number) => Array.from({ length: n }, (_, i) => i);

/** Colunas com cartões: o Dia (profissionais), a Semana (dias) e o quadro por situação. */
function Colunas({ n, className }: { n: number; className: string }) {
  return (
    <div className={cn("grid gap-3", className)}>
      {vezes(n).map((i) => (
        <div key={i} className="space-y-2 rounded-md border border-border p-2">
          <Barra className="h-4 w-20" />
          <Barra className="h-16 w-full" />
          <Barra className="h-10 w-full" />
          <Barra className="h-24 w-full" />
        </div>
      ))}
    </div>
  );
}

function Forma({ formato }: { formato: Formato }) {
  if (formato === "dia") return <Colunas n={3} className="grid-cols-1 md:grid-cols-3" />;
  if (formato === "semana") return <Colunas n={7} className="grid-cols-1 md:grid-cols-7" />;
  if (formato === "situacao") {
    return <Colunas n={6} className="grid-cols-2 md:grid-cols-3 xl:grid-cols-6" />;
  }
  if (formato === "mes") {
    return (
      <div className="grid grid-cols-7 gap-1">
        {vezes(35).map((i) => (
          <Barra key={i} className="h-14 md:h-20" />
        ))}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {vezes(5).map((i) => (
        <div key={i} className="flex items-center gap-4 rounded-xl border border-border p-4">
          <Barra className="h-5 w-12" />
          <div className="space-y-2">
            <Barra className="h-4 w-36" />
            <Barra className="h-3 w-24" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Forma da visão que vai chegar; o leitor de tela ouve só que a agenda está carregando. */
export function EsqueletoDaAgenda({ formato }: { formato: Formato }) {
  return (
    <div role="status" aria-label="Carregando a agenda">
      <span className="sr-only">Carregando a agenda</span>
      <div aria-hidden="true" data-testid={`esqueleto-da-agenda-${formato}`}>
        <Forma formato={formato} />
      </div>
    </div>
  );
}
