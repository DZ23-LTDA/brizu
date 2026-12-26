import { createFileRoute, notFound } from "@tanstack/react-router";
import { EyeOff } from "lucide-react";
import { RemoverEstabelecimento } from "@/components/marketplace/remover-estabelecimento";
import { VitrineCabecalho, VitrineRodape } from "@/components/vitrine/vitrine-isolada";
import { MARCA } from "@/lib/infra/marca";
import { perfilParaRemocao } from "@/lib/marketplace/remocao.functions";

/*
 * G4 (parte 3): qualquer pessoa pede a remoção de um estabelecimento que
 * ninguém reivindicou (LGPD art. 18). O perfil sai da vitrine na hora; não
 * precisa de conta. Perfil reivindicado não aparece aqui: quem cuida dele é o
 * próprio estabelecimento.
 */
export const Route = createFileRoute("/remover/$slug")({
  loader: async ({ params }) => {
    if (!/^[a-z0-9-]{1,160}$/.test(params.slug)) throw notFound();
    const perfil = await perfilParaRemocao({ data: { slug: params.slug } });
    if (!perfil) throw notFound();
    return perfil;
  },
  head: ({ loaderData }) => ({
    meta: [
      { title: `Remover ${loaderData?.name ?? "estabelecimento"} | Brizu` },
      { name: "robots", content: "noindex,nofollow,noarchive" },
      { name: "referrer", content: "same-origin" },
    ],
  }),
  component: RemoverPage,
  // quem chega aqui veio da página da loja (R086): sem cabeçalho do diretório, só o rodapé mínimo
  notFoundComponent: () => (
    <div className="flex min-h-screen flex-col bg-muted/20">
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 pb-16 pt-10 lg:pt-14">
        <h1 className="font-display text-3xl font-black uppercase tracking-tight">
          Estabelecimento não encontrado
        </h1>
        <p className="mt-3 text-muted-foreground">
          Ele não está na vitrine do Brizu (talvez já tenha sido removido) ou é cuidado pelo próprio
          estabelecimento. Dúvidas:{" "}
          <a className="underline" href={`mailto:${MARCA.emailContato}`}>
            {MARCA.emailContato}
          </a>
          .
        </p>
      </main>
      <VitrineRodape />
    </div>
  ),
});

function RemoverPage() {
  const { slug, name } = Route.useLoaderData();

  return (
    <div className="flex min-h-screen flex-col bg-muted/20">
      {/* vitrine isolada (R086): só a identidade da loja, com o nome de volta à página dela */}
      <VitrineCabecalho loja={{ nome: name, href: `/${slug}` }} />
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 pb-16 pt-10 lg:pt-14">
        <EyeOff className="h-10 w-10 text-gold-ink" aria-hidden="true" />
        <h1 className="mt-5 font-display text-4xl font-black uppercase tracking-tighter [overflow-wrap:anywhere]">
          Remover {name}
        </h1>
        <p className="mt-4 text-lg leading-8 text-muted-foreground">
          Este estabelecimento aparece no Brizu só com nome, endereço comercial e ramo, e ninguém
          ainda assumiu o perfil. Se você não quer que ele apareça, peça a remoção: ele sai da
          vitrine e da busca do Brizu na hora e deixa de ser indicado ao Google. Não precisa de
          conta.
        </p>
        <RemoverEstabelecimento slug={slug} nome={name} />
        <p className="mt-6 text-sm text-muted-foreground">
          É o dono?{" "}
          <a className="underline" href={`/reivindicar/${slug}`}>
            Reivindique o perfil
          </a>{" "}
          para cuidar dos dados em vez de remover.
        </p>
      </main>
      <VitrineRodape />
    </div>
  );
}
