import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { listMarketplaceShops } from "@/lib/marketplace/marketplace.functions";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { prettyFromSlug } from "@/lib/marketplace/verticals";
import { ufName } from "@/lib/marketplace/uf";
import { jsonLdScript, shopListJsonLd } from "@/lib/marketplace/jsonld";
import { MarketplaceExplorer } from "@/components/marketplace/marketplace-explorer";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { seoMeta, siteOrigin } from "@/lib/seo";

export const Route = createFileRoute("/buscar/$uf/$cidade")({
  loader: async ({ context, params }) => {
    const cidade = params.cidade.toLowerCase();
    const uf = params.uf.toUpperCase();
    return context.queryClient.ensureQueryData({
      queryKey: ["marketplace", "shops", "uf-cidade", uf, cidade],
      queryFn: () => listMarketplaceShops({ data: { uf, cidade } }),
    });
  },
  head: ({ params, loaderData }) => {
    const cityName = (loaderData?.ok ? loaderData.cityName : null) ?? prettyFromSlug(params.cidade);
    const estado = ufName(params.uf);
    const shops = loaderData?.ok ? loaderData.shops : [];
    return {
      ...seoMeta({
        title: `Beleza e bem-estar em ${cityName}, ${estado} — ${CURRENT_VERTICAL.productName}`,
        description: `Negócios de beleza e bem-estar em ${cityName} (${estado}): serviços, avaliações reais e agendamento online.`,
        path: `/buscar/${params.uf.toLowerCase()}/${params.cidade.toLowerCase()}`,
      }),
      scripts: [
        jsonLdScript(
          shopListJsonLd({
            name: `Beleza e bem-estar em ${cityName}, ${estado}`,
            origin: siteOrigin(),
            shops,
          }),
        ),
      ],
    };
  },
  component: BuscarCidadePage,
});

function BuscarCidadePage() {
  const { uf, cidade } = Route.useParams();
  const data = Route.useLoaderData();
  const vertical = CURRENT_VERTICAL;
  const cityName = (data.ok ? data.cityName : null) ?? prettyFromSlug(cidade);
  const estado = ufName(uf);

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
            Beleza e bem-estar em{" "}
            <span className="text-primary">
              {cityName}, {estado}
            </span>
          </h1>
          <p className="max-w-2xl text-muted-foreground">{vertical.marketplaceSubtitle}</p>
        </header>

        <h2 className="sr-only">
          Estabelecimentos em {cityName}, {estado}
        </h2>
        <MarketplaceExplorer
          shops={data.ok ? data.shops : []}
          vertical={vertical}
          status={data.ok ? "ready" : "error"}
          lockedCity={cityName}
          lockedUf={uf.toUpperCase()}
        />
        <div className="py-12" />
      </main>
      <PublicFooter />
    </div>
  );
}
