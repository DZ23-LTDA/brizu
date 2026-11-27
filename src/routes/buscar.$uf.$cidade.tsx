import { createFileRoute } from "@tanstack/react-router";
import { listMarketplaceShops } from "@/lib/marketplace/marketplace.functions";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { prettyFromSlug } from "@/lib/marketplace/verticals";
import { ufName } from "@/lib/marketplace/uf";
import { jsonLdScript, shopListJsonLd } from "@/lib/marketplace/jsonld";
import { seoMeta, siteOrigin } from "@/lib/seo";
import { MarketplaceLocalPage } from "@/components/marketplace/marketplace-local-page";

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
  const cityName = (data.ok ? data.cityName : null) ?? prettyFromSlug(cidade);
  return (
    <MarketplaceLocalPage
      lugar={`${cityName}, ${ufName(uf)}`}
      voltar="Todas as cidades"
      shops={data.ok ? data.shops : []}
      ok={data.ok}
      lockedCity={cityName}
      lockedUf={uf.toUpperCase()}
    />
  );
}
