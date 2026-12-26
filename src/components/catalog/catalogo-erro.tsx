import { useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PublicFooter } from "@/components/public/public-footer";
import { PublicHeader } from "@/components/public/public-header";
import { logger } from "@/lib/infra/logger";
import { reportLovableError } from "@/lib/infra/lovable-error-reporting";
import { recoverFailedRoute } from "@/lib/infra/route-error-recovery";

/**
 * Tela de erro da busca em /sou-cliente. Fica fora do arquivo da rota porque
 * o roteador não divide o código de um arquivo de rota que exporta algo além
 * da própria rota (aviso do TanStack Router).
 */
export function CatalogErro({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const [tentando, setTentando] = useState(false);

  // Mesma telemetria da boundary raiz: falha da busca não some em silêncio.
  useEffect(() => {
    logger.error("Catalog search error", error);
    reportLovableError(error instanceof Error ? error : new Error(String(error)), {
      boundary: "sou_cliente_catalog",
    });
  }, [error]);

  async function tentarDeNovo() {
    setTentando(true);
    try {
      // Mesma recuperação da boundary raiz: revalida o loader E zera a boundary
      // (também cobre erro de renderização, não só falha do loader).
      await recoverFailedRoute({ invalidate: () => router.invalidate(), reset });
    } catch (e) {
      logger.error("Catalog retry failed", e);
    } finally {
      setTentando(false);
    }
  }
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />
      <main className="mx-auto grid w-full max-w-7xl flex-1 place-items-center px-4 pb-16 pt-36 text-center sm:pt-40">
        <div role="alert" className="max-w-md">
          <Search className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden="true" />
          <h1 className="mt-4 text-2xl font-bold">Não conseguimos carregar a busca agora</h1>
          <p className="mt-2 text-muted-foreground">
            Pode ser uma instabilidade rápida. Tente de novo em instantes.
          </p>
          <Button className="mt-6" onClick={() => void tentarDeNovo()} disabled={tentando}>
            {tentando ? "Tentando…" : "Tentar de novo"}
          </Button>
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
