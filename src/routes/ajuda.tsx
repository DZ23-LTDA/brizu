import { MARCA } from "@/lib/infra/marca";
import { linkWhatsApp } from "@/lib/comum/format";
import { createFileRoute, Link } from "@tanstack/react-router";
import { PublicLayout } from "@/components/public/public-layout";
import { seoMeta } from "@/lib/conteudo/seo";
import { BookOpen, MessageCircle, Mail, FileText, LifeBuoy } from "lucide-react";
import { LogoMarca } from "@/components/logo-marca";

export const Route = createFileRoute("/ajuda")({
  head: () =>
    seoMeta({
      title: "Central de Ajuda — Brizu",
      description:
        "Tutoriais, guias e suporte do Brizu: agenda online, sinal via Pix, lembretes no WhatsApp, clientes, caixa e pagamentos para negócios de beleza e bem-estar.",
      path: "/ajuda",
    }),
  component: HelpPage,
});

function HelpPage() {
  return (
    <PublicLayout
      eyebrow="Suporte"
      title="Central de Ajuda"
      subtitle="Encontre tutoriais e fale com nosso time quando precisar."
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Card
          icon={BookOpen}
          title="Primeiros passos"
          desc="Como cadastrar sua empresa, adicionar serviços e profissionais."
        />
        <Card
          icon={MessageCircle}
          title="WhatsApp"
          desc="Conecte o número da loja para enviar confirmações e lembretes automáticos."
        />
        <Card
          icon={FileText}
          title="Agenda e bloqueios"
          desc="Horários de trabalho, exceções, feriados e regras anti no-show."
        />
        <Card
          icon={LifeBuoy}
          title="Pagamentos"
          desc="Como cobrar, configurar comissões e fechar caixa."
        />
      </div>

      <div className="mt-12 rounded-xl border border-border bg-surface p-6">
        <h2 className="text-xl font-bold">Precisa de ajuda agora?</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Nosso time responde em horário comercial.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <a
            href={linkWhatsApp(
              MARCA.whatsappSuporte,
              "Olá! Vim pela ajuda do site Brizu. [origem:BRIZU]",
            )}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-10 any-pointer-coarse:min-h-11 items-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
          >
            <LogoMarca marca="whatsapp" /> WhatsApp
          </a>
          <a
            href={`mailto:${MARCA.emailContato}`}
            className="inline-flex h-10 any-pointer-coarse:min-h-11 items-center gap-2 rounded-md border border-border px-4 text-sm font-semibold hover:bg-surface"
          >
            <Mail className="h-4 w-4" /> E-mail
          </a>
          <Link
            to="/faq"
            className="inline-flex h-10 any-pointer-coarse:min-h-11 items-center rounded-md border border-border px-4 text-sm font-semibold hover:bg-surface"
          >
            Ver FAQ
          </Link>
        </div>
      </div>
    </PublicLayout>
  );
}

function Card({ icon: Icon, title, desc }: { icon: typeof BookOpen; title: string; desc: string }) {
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
