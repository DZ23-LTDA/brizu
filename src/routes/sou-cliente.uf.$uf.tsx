import { createFileRoute } from "@tanstack/react-router";
import { PaginaDeLugar } from "@/components/marketplace/pagina-de-lugar";
import { carregarLugar, headDoLugar } from "@/lib/marketplace/lugar";

/** Marketplace por estado. Ver lib/marketplace/lugar.ts. */
export const Route = createFileRoute("/sou-cliente/uf/$uf")({
  loader: ({ context, params }) =>
    carregarLugar(context.queryClient, { tipo: "uf", uf: params.uf }),
  head: ({ params, loaderData }) => headDoLugar({ tipo: "uf", uf: params.uf }, loaderData),
  component: UfPage,
});

function UfPage() {
  const { uf } = Route.useParams();
  return <PaginaDeLugar lugar={{ tipo: "uf", uf }} dados={Route.useLoaderData()} />;
}
