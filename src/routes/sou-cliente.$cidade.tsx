import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { listMarketplaceShops } from "@/lib/marketplace/marketplace.functions";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { prettyFromSlug } from "@/lib/marketplace/verticals";
import { jsonLdScript, shopListJsonLd } from "@/lib/marketplace/jsonld";
import { MarketplaceExplorer } from "@/components/marketplace/marketplace-explorer";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { seoMeta, siteOrigin } from "@/lib/seo";

/**
 * Marketplace por cidade.
 *
 * A descrição anterior prometia "barbearias, salões e clínicas de estética" —
 * o que era literalmente verdade, porque a consulta não filtrava
 * `business_type` e trazia as três coisas. O DZ23 Barber é o produto de
 * barbearia; salões e estéticas vivem no DZ23 Beleza. O núcleo compartilhado
 * agora segmenta no servidor, e o texto voltou a corresponder ao que a página
 * mostra.
 */
export const Route = createFileRoute("/sou-cliente/$cidade")({
  loader: async ({ context, params }) => {
    const cidade = params.cidade.toLowerCase();
    return context.queryClient.ensureQueryData({
      queryKey: ["marketplace", "shops", "cidade", cidade],
      queryFn: () => listMarketplaceShops({ data: { cidade } }),
    });
  },
  head: ({ params, loaderData }) => {
    const v = CURRENT_VERTICAL;
    const cityName = (loaderData?.ok ? loaderData.cityName : null) ?? prettyFromSlug(params.cidade);
    const shops = loaderData?.ok ? loaderData.shops : [];
    return {
      ...seoMeta({
        title: `Beleza e bem-estar em ${cityName} — ${v.productName}`,
        description: `Compare negócios de beleza e bem-estar em ${cityName}: serviços, avaliações reais e agendamento online em segundos.`,
        path: `/sou-cliente/${params.cidade.toLowerCase()}`,
        // Esta rota histórica não inclui UF e pode ser ambígua. A URL
        // indexável é /buscar/:uf/:cidade, publicada no sitemap dinâmico.
        noindex: true,
      }),
      scripts: [
        jsonLdScript(
          shopListJsonLd({
            name: `Beleza e bem-estar em ${cityName}`,
            origin: siteOrigin(),
            shops,
          }),
        ),
      ],
    };
  },
  component: CidadePage,
});

function CidadePage() {
  const { cidade } = Route.useParams();
  const data = Route.useLoaderData();
  const vertical = CURRENT_VERTICAL;
  const cityName = (data.ok ? data.cityName : null) ?? prettyFromSlug(cidade);

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        <nav aria-label="Trilha" className="pt-8">
          <Link
            to="/sou-cliente"
            className="inline-flex items-center gap-1 text-sm font-bold text-muted-foreground hover:text-primary"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Todas as cidades
          </Link>
        </nav>

        <header className="space-y-3 py-8">
          <h1 className="font-display text-3xl font-black uppercase tracking-tighter md:text-5xl">
            Beleza e bem-estar em <span className="text-primary">{cityName}</span>
          </h1>
          <p className="max-w-2xl text-muted-foreground">{vertical.marketplaceSubtitle}</p>
        </header>

        <MarketplaceExplorer
          shops={data.ok ? data.shops : []}
          vertical={vertical}
          status={data.ok ? "ready" : "error"}
          lockedCity={cityName}
        />
        <div className="py-12" />
      </main>
      <PublicFooter />
    </div>
  );
}
