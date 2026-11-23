import { createFileRoute, Link } from "@tanstack/react-router";
import { PublicLayout } from "@/components/public/public-layout";
import { BookOpen, MessageCircle, Mail, Phone, FileText, LifeBuoy } from "lucide-react";

const SITE_URL = "https://www.dz23barber.com.br";

export const Route = createFileRoute("/ajuda")({
  head: () => ({
    meta: [
      { title: "Central de Ajuda — DZ23 Barber" },
      {
        name: "description",
        content: "Tutoriais, guias e suporte para tirar o máximo da DZ23 Barber.",
      },
      { property: "og:title", content: "Central de Ajuda — DZ23 Barber" },
      { property: "og:url", content: `${SITE_URL}/ajuda` },
    ],
    links: [{ rel: "canonical", href: `${SITE_URL}/ajuda` }],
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
          desc="Como cadastrar sua barbearia, adicionar serviços e profissionais."
        />
        <Card
          icon={MessageCircle}
          title="WhatsApp e IA Sofia"
          desc="Conecte o número e configure a Sofia para atender 24/7."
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
            href="https://wa.me/5561947581471?text=Ol%C3%A1%21%20Vim%20pela%20ajuda%20do%20site%20DZ23%20Barber.%20%5Borigem%3ADZ23BARBER%5D"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-10 items-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
          >
            <Phone className="h-4 w-4" /> WhatsApp
          </a>
          <a
            href="mailto:contato@dz23barber.com.br"
            className="inline-flex h-10 items-center gap-2 rounded-md border border-border px-4 text-sm font-semibold hover:bg-surface"
          >
            <Mail className="h-4 w-4" /> E-mail
          </a>
          <Link
            to="/faq"
            className="inline-flex h-10 items-center rounded-md border border-border px-4 text-sm font-semibold hover:bg-surface"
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
