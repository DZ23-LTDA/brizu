import { createFileRoute } from "@tanstack/react-router";
import { LugarErro } from "@/components/marketplace/lugar-erro";
import { PaginaDeLugar } from "@/components/marketplace/pagina-de-lugar";
import { carregarLugar, headDoLugar } from "@/lib/marketplace/lugar";

/** Marketplace por estado. Ver lib/marketplace/lugar.ts. */
export const Route = createFileRoute("/sou-cliente/uf/$uf")({
  loader: ({ context, params }) =>
    carregarLugar(context.queryClient, { tipo: "uf", uf: params.uf }),
  head: ({ params, loaderData }) => headDoLugar({ tipo: "uf", uf: params.uf }, loaderData),
  // falha de leitura: 500 com esta tela, nunca lista vazia (TEC-16)
  errorComponent: LugarErro,
  component: UfPage,
});

function UfPage() {
  const { uf } = Route.useParams();
  return <PaginaDeLugar lugar={{ tipo: "uf", uf }} dados={Route.useLoaderData()} />;
}
