import { createFileRoute } from "@tanstack/react-router";
import { catalogSearchSchema } from "@/lib/marketplace/search-params";
import { BarberCatalog, type CatalogSearch } from "@/components/catalog/barber-catalog";
import { CatalogErro } from "@/components/catalog/catalogo-erro";
import { PublicFooter } from "@/components/public/public-footer";
import { PublicHeader } from "@/components/public/public-header";
import { searchBarberCatalog } from "@/lib/loja/barber-catalog.server";
import { seoMeta } from "@/lib/conteudo/seo";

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
        data: deps.data || undefined,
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
    data: routeSearch.data ?? "",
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
