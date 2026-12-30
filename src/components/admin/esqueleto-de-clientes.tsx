import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Barra cinza que não pulsa para quem pede menos movimento. */
function Barra({ className }: { className: string }) {
  return <Skeleton className={cn("motion-reduce:animate-none", className)} />;
}

/**
 * Forma da lista de clientes enquanto os dados não chegam: cartões no celular,
 * linhas no computador. O leitor de tela ouve só o rótulo.
 */
export function EsqueletoDeClientes({ rotulo }: { rotulo: string }) {
  return (
    <div role="status" aria-label={rotulo}>
      <span className="sr-only">{rotulo}</span>
      <div aria-hidden="true" className="divide-y divide-border/60 max-md:space-y-2">
        {[0, 1, 2, 3, 4].map((i) => (
          <div
            key={i}
            data-testid="esqueleto-de-cliente"
            className="flex items-center justify-between gap-4 py-3 max-md:rounded-xl max-md:border max-md:border-border max-md:bg-card max-md:p-4"
          >
            <div className="space-y-2">
              <Barra className="h-4 w-40" />
              <Barra className="h-3 w-28" />
            </div>
            <Barra className="h-5 w-16" />
            <Barra className="h-4 w-20 max-md:hidden" />
            <Barra className="h-4 w-20 max-md:hidden" />
            <Barra className="h-8 w-28 max-md:hidden" />
          </div>
        ))}
      </div>
    </div>
  );
}
