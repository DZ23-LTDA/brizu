import { createFileRoute, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { logger } from "@/lib/logger";
import { reportLovableError } from "@/lib/lovable-error-reporting";
import { recoverFailedRoute } from "@/lib/route-error-recovery";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { catalogSearchSchema } from "@/lib/marketplace/search-params";
import { BarberCatalog, type CatalogSearch } from "@/components/catalog/barber-catalog";
import { PublicFooter } from "@/components/public/public-footer";
import { PublicHeader } from "@/components/public/public-header";
import { searchBarberCatalog } from "@/lib/barber-catalog.server";
import { seoMeta } from "@/lib/seo";

export const Route = createFileRoute("/sou-cliente/")({
  validateSearch: catalogSearchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) =>
    searchBarberCatalog({
      data: {
        query: deps.q,
        state: deps.uf,
        city: deps.cidade,
        neighborhood: deps.bairro,
        service: deps.servico,
        availability: deps.disponibilidade === "sim" ? true : undefined,
        page: deps.pagina - 1,
        pageSize: 20,
      },
    }),
  head: () =>
    seoMeta({
      title: "Agendar agora — encontre onde agendar perto de você | Brizu",
      description:
        "Busque estabelecimentos por nome, cidade, bairro ou serviço. O agendamento Brizu aparece somente quando o estabelecimento está ativo e com agenda habilitada.",
      path: "/sou-cliente",
    }),
  component: CatalogPage,
  // Falha momentânea da busca (rede, banco lento) não derruba o site inteiro:
  // a pessoa continua na página de busca e pode tentar de novo.
  errorComponent: CatalogErro,
});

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

function CatalogPage() {
  const result = Route.useLoaderData();
  const routeSearch = Route.useSearch();
  const search: CatalogSearch = {
    q: routeSearch.q ?? "",
    uf: routeSearch.uf ?? "",
    cidade: routeSearch.cidade ?? "",
    bairro: routeSearch.bairro ?? "",
    servico: routeSearch.servico ?? "",
    disponibilidade: routeSearch.disponibilidade ?? "",
    pagina: routeSearch.pagina ?? 1,
  };
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 pb-16 pt-36 sm:pt-40">
        {/* Chave = parâmetros: nova busca na URL remonta o catálogo (campos e "perto de mim" zerados). */}
        <BarberCatalog key={JSON.stringify(search)} result={result} search={search} />
      </main>
      <PublicFooter />
    </div>
  );
}
