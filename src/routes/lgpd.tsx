import { MARCA } from "@/lib/infra/marca";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ControladorDados } from "@/components/public/controlador-dados";
import { PedirSemConta } from "@/components/lgpd/pedir-sem-conta";
import { PublicLayout } from "@/components/public/public-layout";
import { seoMeta } from "@/lib/conteudo/seo";
import { getIdentidadeDaLojaPublicada } from "@/lib/loja/barber-catalog.server";
import { FORMATO_DO_SLUG } from "@/lib/loja/slugs-reservados";
import { ShieldCheck, Eye, Trash2, Download } from "lucide-react";

/**
 * `?loja=<endereço>` vem do rodapé da página do estabelecimento. Só o publicado mostra o nome. Fora da vitrine, inexistente ou
 * com falha na leitura, a tela mostra o endereço que veio no link: igual nos três casos, para não dizer quem existe.
 */
export const Route = createFileRoute("/lgpd")({
  validateSearch: (busca: Record<string, unknown>): { loja?: string } =>
    typeof busca.loja === "string" && FORMATO_DO_SLUG.test(busca.loja) ? { loja: busca.loja } : {},
  loaderDeps: ({ search }) => ({ loja: search.loja }),
  loader: async ({ deps }) => {
    if (!deps.loja) return { loja: null };
    const publicada = await getIdentidadeDaLojaPublicada({ data: { slug: deps.loja } }).catch(
      () => null,
    );
    return { loja: publicada ?? { slug: deps.loja, nome: `/${deps.loja}` } };
  },
  head: () =>
    seoMeta({
      title: "LGPD — Brizu",
      description:
        "Como o Brizu cumpre a Lei Geral de Proteção de Dados (LGPD): seus direitos, como pedir acesso, correção ou exclusão dos dados e quem é o controlador.",
      path: "/lgpd",
    }),
  component: LgpdPage,
});

function LgpdPage() {
  const { loja } = Route.useLoaderData();
  return (
    <PublicLayout
      title="LGPD — Lei Geral de Proteção de Dados"
      subtitle="O Brizu está em conformidade com a Lei 13.709/2018 e adota as melhores práticas de proteção de dados."
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Card
          icon={Eye}
          title="Acesso aos dados"
          desc="Você pode solicitar uma cópia de todos os dados que mantemos sobre você."
        />
        <Card
          icon={Download}
          title="Portabilidade"
          desc="No seu perfil, em Seus dados, “Baixar meus dados” gera um arquivo JSON com sua conta, cadastros nas lojas, agendamentos, anamnese, fichas técnicas, fotos, conversas de WhatsApp e análises da assistente."
        />
        <Card
          icon={ShieldCheck}
          title="Correção"
          desc="Solicite a correção de informações incompletas, inexatas ou desatualizadas."
        />
        <Card
          icon={Trash2}
          title="Exclusão"
          desc="Peça a eliminação dos dados pessoais tratados com base no consentimento."
        />
      </div>

      <section id="pedir" aria-labelledby="pedir-titulo" className="mt-12 scroll-mt-32">
        {/* o nome que aparece no link do aviso por WhatsApp */}
        <span id="apagar-meus-dados" className="block scroll-mt-32" />
        <h2 id="pedir-titulo" className="titulo-bloco">
          Pedir para apagar ou corrigir seus dados sem ter conta
        </h2>
        <p className="mb-6 mt-2 text-muted-foreground">
          Escolha o estabelecimento e confirme seu celular. Enviamos um código pelo WhatsApp.
        </p>
        <PedirSemConta key={loja?.slug} inicial={loja} />
      </section>

      <div className="texto-de-leitura mt-12">
        <ControladorDados />
        <h2>Bases legais</h2>
        <p>
          Tratamos dados pessoais com base em: execução de contrato, cumprimento de obrigação legal,
          legítimo interesse e consentimento do titular.
        </p>

        <h2>Encarregado (DPO)</h2>
        <p>
          Para exercer qualquer direito previsto na LGPD, escreva para{" "}
          <a href={`mailto:${MARCA.emailContato}`}>{MARCA.emailContato}</a>. Respondemos em até 15
          dias úteis.
        </p>

        <h2>Incidentes</h2>
        <p>
          Em caso de incidente de segurança que possa acarretar risco aos titulares, comunicaremos a
          ANPD e os titulares afetados conforme exige a lei.
        </p>
      </div>

      <div className="mt-10 flex flex-wrap gap-3">
        <Link
          to="/politica"
          className="inline-flex h-11 items-center rounded-md bg-primary px-6 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
        >
          Política de Privacidade
        </Link>
        <Link
          to="/termos"
          className="inline-flex h-11 items-center rounded-md border border-border px-6 text-sm font-semibold hover:bg-surface"
        >
          Termos de Uso
        </Link>
      </div>
    </PublicLayout>
  );
}

function Card({ icon: Icon, title, desc }: { icon: typeof Eye; title: string; desc: string }) {
  return (
    <div className="rounded-xl border border-border bg-surface p-6">
      <div className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-primary text-primary-foreground">
        <Icon className="h-5 w-5" />
      </div>
      <h3 className="mt-4 text-base font-bold">{title}</h3>
      <p className="mt-1.5 text-sm text-muted-foreground">{desc}</p>
    </div>
  );
}
