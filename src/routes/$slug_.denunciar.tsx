import { createFileRoute, notFound } from "@tanstack/react-router";
import { Flag } from "lucide-react";
import { DenunciarPerfil } from "@/components/marketplace/denunciar-perfil";
import { VitrineCabecalho, VitrineRodape } from "@/components/vitrine/vitrine-isolada";
import { getBarberCatalogProfile } from "@/lib/loja/barber-catalog.server";

/*
 * 1.206: "Denunciar este perfil". Só perfil publicado; sem conta. Fica fora da busca (noindex).
 */
export const Route = createFileRoute("/$slug_/denunciar")({
  loader: async ({ params }) => {
    if (!/^[a-z0-9-]{1,160}$/.test(params.slug)) throw notFound();
    const perfil = await getBarberCatalogProfile({ data: { slug: params.slug } });
    if (!perfil || perfil.published !== true) throw notFound();
    return { slug: params.slug, name: perfil.name };
  },
  head: ({ loaderData }) => ({
    meta: [
      { title: `Denunciar ${loaderData?.name ?? "perfil"} | Brizu` },
      { name: "robots", content: "noindex,nofollow,noarchive" },
      { name: "referrer", content: "same-origin" },
    ],
  }),
  component: DenunciarPage,
  notFoundComponent: () => (
    <div className="flex min-h-screen flex-col bg-muted/20">
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 pb-16 pt-10 lg:pt-14">
        <h1 className="titulo-pagina">Perfil não encontrado</h1>
        <p className="mt-3 text-muted-foreground">
          Este perfil não está publicado no Brizu no momento. Confira o endereço da página.
        </p>
      </main>
      <VitrineRodape />
    </div>
  ),
});

function DenunciarPage() {
  const { slug, name } = Route.useLoaderData();

  return (
    <div className="flex min-h-screen flex-col bg-muted/20">
      <VitrineCabecalho loja={{ nome: name, href: `/${slug}` }} />
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 pb-16 pt-10 lg:pt-14">
        <Flag className="h-10 w-10 text-gold-ink" aria-hidden="true" />
        <h1 className="titulo-pagina mt-5 [overflow-wrap:anywhere]">Denunciar {name}</h1>
        <p className="mt-4 leading-7 text-muted-foreground">
          Conte o que está errado neste perfil. A equipe do Brizu analisa; não precisa de conta.
        </p>
        <DenunciarPerfil slug={slug} nome={name} />
      </main>
      <VitrineRodape />
    </div>
  );
}
