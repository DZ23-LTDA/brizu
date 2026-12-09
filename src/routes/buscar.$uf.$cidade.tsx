import { createFileRoute } from "@tanstack/react-router";
import { LugarErro } from "@/components/marketplace/lugar-erro";
import { PaginaDeLugar } from "@/components/marketplace/pagina-de-lugar";
import { carregarLugar, headDoLugar } from "@/lib/marketplace/lugar";

/** Marketplace por cidade com UF: a página indexável (sitemap). Ver lib/marketplace/lugar.ts. */
export const Route = createFileRoute("/buscar/$uf/$cidade")({
  loader: ({ context, params }) =>
    carregarLugar(context.queryClient, { tipo: "uf-cidade", uf: params.uf, cidade: params.cidade }),
  head: ({ params, loaderData }) =>
    headDoLugar({ tipo: "uf-cidade", uf: params.uf, cidade: params.cidade }, loaderData),
  // falha de leitura: 500 com esta tela, nunca lista vazia (TEC-16)
  errorComponent: LugarErro,
  component: BuscarCidadePage,
});

function BuscarCidadePage() {
  const { uf, cidade } = Route.useParams();
  return <PaginaDeLugar lugar={{ tipo: "uf-cidade", uf, cidade }} dados={Route.useLoaderData()} />;
}
