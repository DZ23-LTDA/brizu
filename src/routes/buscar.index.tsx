import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { marketplaceSearchSchema } from "@/lib/marketplace/search-params";
import { useEffect } from "react";
import { listMarketplaceShops } from "@/lib/marketplace/marketplace.functions";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { MarketplaceExplorer } from "@/components/marketplace/marketplace-explorer";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { trackMarketplaceEvent } from "@/lib/marketplace-analytics";
import { seoMeta } from "@/lib/seo";

/**
 * Busca do marketplace.
 *
 * A implementação anterior recebia uma prop `businessType`, usava-a como
 * dependência de efeito e mandava para a analytics — e NUNCA filtrava a lista
 * por ela. O resultado é que a página intitulada "Barbearias próximas" listava
 * salões e clínicas de estética junto, porque a consulta trazia os três tipos.
 * Ninguém sequer passava a prop.
 *
 * Agora usa o mesmo núcleo do `/sou-cliente`: a segmentação por vertical
 * acontece no servidor, e a busca fina (texto, segmento, UF, cidade,
 * proximidade com raio progressivo) fica no explorador compartilhado.
 */
export const Route = createFileRoute("/buscar/")({
  validateSearch: marketplaceSearchSchema,
  loader: ({ context }) =>
    context.queryClient.ensureQueryData({
      queryKey: ["marketplace", "shops", "all"],
      queryFn: () => listMarketplaceShops({ data: {} }),
    }),
  head: () =>
    seoMeta({
      title: `Buscar beleza e bem-estar — ${CURRENT_VERTICAL.productName}`,
      description: CURRENT_VERTICAL.marketplaceSubtitle,
      path: "/buscar",
      // Listagem com filtro livre: a página canônica para indexar é a de cidade.
      noindex: true,
    }),
  component: BuscarPage,
});

function BuscarPage() {
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const vertical = CURRENT_VERTICAL;

  useEffect(() => {
    if (!search.q && !search.uf && !search.cidade) return;
    const t = setTimeout(() => {
      trackMarketplaceEvent({
        event: "search",
        city: search.cidade || null,
        state: search.uf || null,
        metadata: { q: search.q, vertical: vertical.id },
      });
    }, 800);
    return () => clearTimeout(t);
  }, [search.q, search.uf, search.cidade, vertical.id]);

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        <header className="space-y-3 py-10">
          <h1 className="font-display text-3xl font-black uppercase tracking-tighter md:text-5xl">
            Estabelecimentos <span className="text-primary">próximos</span>
          </h1>
          <p className="max-w-2xl text-muted-foreground">{vertical.marketplaceSubtitle}</p>
        </header>

        <MarketplaceExplorer
          shops={data.ok ? data.shops : []}
          vertical={vertical}
          status={data.ok ? "ready" : "error"}
          onRetry={() => navigate({ to: "/buscar", search: { q: "", uf: "", cidade: "" } })}
          {...(search.uf ? { lockedUf: search.uf.toUpperCase() } : {})}
          {...(search.cidade ? { lockedCity: search.cidade } : {})}
        />
        <div className="py-12" />
      </main>
      <PublicFooter />
    </div>
  );
}
