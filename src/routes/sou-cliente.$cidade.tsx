import { createFileRoute } from "@tanstack/react-router";
import { listMarketplaceShops } from "@/lib/marketplace/marketplace.functions";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { prettyFromSlug } from "@/lib/marketplace/verticals";
import { jsonLdScript, shopListJsonLd } from "@/lib/marketplace/jsonld";
import { seoMeta, siteOrigin } from "@/lib/seo";
import { MarketplaceLocalPage } from "@/components/marketplace/marketplace-local-page";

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
  const cityName = (data.ok ? data.cityName : null) ?? prettyFromSlug(cidade);
  return (
    <MarketplaceLocalPage
      lugar={cityName}
      voltar="Todas as cidades"
      shops={data.ok ? data.shops : []}
      ok={data.ok}
      lockedCity={cityName}
    />
  );
}
