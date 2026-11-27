import { createFileRoute } from "@tanstack/react-router";
import { listMarketplaceShops } from "@/lib/marketplace/marketplace.functions";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { ufName } from "@/lib/marketplace/uf";
import { jsonLdScript, shopListJsonLd } from "@/lib/marketplace/jsonld";
import { seoMeta, siteOrigin } from "@/lib/seo";
import { MarketplaceLocalPage } from "@/components/marketplace/marketplace-local-page";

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
  return (
    <MarketplaceLocalPage
      lugar={ufName(uf)}
      voltar="Voltar ao marketplace"
      shops={data.ok ? data.shops : []}
      ok={data.ok}
      lockedUf={uf.toUpperCase()}
    />
  );
}
