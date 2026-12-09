import { createFileRoute } from "@tanstack/react-router";
import { LugarErro } from "@/components/marketplace/lugar-erro";
import { PaginaDeLugar } from "@/components/marketplace/pagina-de-lugar";
import { carregarLugar, headDoLugar } from "@/lib/marketplace/lugar";

/**
 * Marketplace por cidade, sem UF (rota histórica, fora do índice: a indexável
 * é /buscar/:uf/:cidade). Ver lib/marketplace/lugar.ts.
 */
export const Route = createFileRoute("/sou-cliente/$cidade")({
  loader: ({ context, params }) =>
    carregarLugar(context.queryClient, { tipo: "cidade", cidade: params.cidade }),
  head: ({ params, loaderData }) =>
    headDoLugar({ tipo: "cidade", cidade: params.cidade }, loaderData),
  // falha de leitura: 500 com esta tela, nunca lista vazia (TEC-16)
  errorComponent: LugarErro,
  component: CidadePage,
});

function CidadePage() {
  const { cidade } = Route.useParams();
  return <PaginaDeLugar lugar={{ tipo: "cidade", cidade }} dados={Route.useLoaderData()} />;
}
