import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { listMarketplaceShops } from "@/lib/marketplace/marketplace.functions";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { ufName } from "@/lib/marketplace/uf";
import { jsonLdScript, shopListJsonLd } from "@/lib/marketplace/jsonld";
import { MarketplaceExplorer } from "@/components/marketplace/marketplace-explorer";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { seoMeta, siteOrigin } from "@/lib/seo";

/** Paridade com o DZ23 Beleza: busca por estado, que só existia por cidade. */
export const Route = createFileRoute("/sou-cliente/uf/$uf")({
  loader: async ({ context, params }) => {
    const uf = params.uf.toUpperCase();
    return context.queryClient.ensureQueryData({
      queryKey: ["marketplace", "shops", "uf", uf],
      queryFn: () => listMarketplaceShops({ data: { uf } }),
    });
  },
  head: ({ params, loaderData }) => {
    const v = CURRENT_VERTICAL;
    const name = ufName(params.uf);
    const shops = loaderData?.ok ? loaderData.shops : [];
    return {
      ...seoMeta({
        title: `Beleza e bem-estar em ${name} — ${v.productName}`,
        description: `Descubra negócios de beleza e bem-estar em ${name}, por cidade e por especialidade.`,
        path: `/sou-cliente/uf/${params.uf.toLowerCase()}`,
      }),
      scripts: [
        jsonLdScript(
          shopListJsonLd({ name: `Beleza e bem-estar em ${name}`, origin: siteOrigin(), shops }),
        ),
      ],
    };
  },
  component: UfPage,
});

function UfPage() {
  const { uf } = Route.useParams();
  const data = Route.useLoaderData();
  const vertical = CURRENT_VERTICAL;
  const name = ufName(uf);

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        <nav aria-label="Trilha" className="pt-8">
          <Link
            to="/sou-cliente"
            className="inline-flex items-center gap-1 text-sm font-bold text-muted-foreground hover:text-primary"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Voltar ao marketplace
          </Link>
        </nav>

        <header className="space-y-3 py-8">
          <h1 className="font-display text-3xl font-black uppercase tracking-tighter md:text-5xl">
            Beleza e bem-estar em <span className="text-primary">{name}</span>
          </h1>
          <p className="max-w-2xl text-muted-foreground">{vertical.marketplaceSubtitle}</p>
        </header>

        <h2 className="sr-only">Estabelecimentos em {name}</h2>
        <MarketplaceExplorer
          shops={data.ok ? data.shops : []}
          vertical={vertical}
          status={data.ok ? "ready" : "error"}
          lockedUf={uf.toUpperCase()}
        />
        <div className="py-12" />
      </main>
      <PublicFooter />
    </div>
  );
}
