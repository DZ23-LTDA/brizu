import type { ReactNode } from "react";
import { AlertCircle, SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Estados de carregamento, vazio e erro do marketplace.
 *
 * ORIGEM COMPARTILHADA com `dz23barber` e `dz23-beleza`. Nada confere que os
 * repositórios sigam iguais. Este arquivo mudou aqui depois da origem (último
 * ajuste, pelo histórico do git: 2026-11-23): não presuma igualdade; ao copiar
 * para lá, compare antes.
 *
 * Os três são DISTINTOS de propósito. "Nenhum resultado para este filtro" e
 * "não conseguimos falar com o servidor" são fatos diferentes, e mostrar a
 * mesma tela para os dois faz o cliente achar que a cidade dele não tem nada
 * quando na verdade a consulta falhou.
 */

export function MarketplaceLoading({ count = 6 }: { count?: number }) {
  return (
    <div
      className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3"
      aria-busy="true"
      aria-live="polite"
    >
      <span className="sr-only">Carregando estabelecimentos…</span>
      {/* segue o ShopCard comum (capa 16:9, nome, cidade, uma etiqueta): reduz o pulo ao chegar */}
      {Array.from({ length: count }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          data-testid="esqueleto-de-estabelecimento"
          className="overflow-hidden rounded-2xl border border-border bg-card"
        >
          <Skeleton className="aspect-[16/9] w-full rounded-none motion-reduce:animate-none" />
          <div className="flex flex-col gap-2 p-4">
            <Skeleton className="h-[1.375rem] w-2/3 motion-reduce:animate-none" />
            <Skeleton className="h-5 w-1/2 motion-reduce:animate-none" />
            <Skeleton className="mt-2 h-[1.375rem] w-24 rounded-full motion-reduce:animate-none" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function MarketplaceEmpty({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-dashed border-border py-16 text-center">
      <SearchX className="mx-auto h-10 w-10 text-muted-foreground opacity-40" aria-hidden="true" />
      <p className="mt-4 font-bold">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{description}</p>
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}

export function MarketplaceError({ onRetry }: { onRetry?: (() => void) | undefined }) {
  return (
    <div
      role="alert"
      className="rounded-2xl border border-destructive/30 bg-destructive/5 py-16 text-center"
    >
      <AlertCircle className="mx-auto h-10 w-10 text-destructive opacity-70" aria-hidden="true" />
      <p className="mt-4 font-bold">Não conseguimos carregar os estabelecimentos</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
        A falha foi nossa, não na sua busca. Tente de novo em instantes.
      </p>
      {onRetry ? (
        <Button variant="outline" className="mt-6" onClick={onRetry}>
          Tentar de novo
        </Button>
      ) : null}
    </div>
  );
}
