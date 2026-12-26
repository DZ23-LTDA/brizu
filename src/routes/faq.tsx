import { createFileRoute, Link } from "@tanstack/react-router";
import { FAQ } from "@/lib/conteudo/faq-publico";
import { jsonLdSeguro, seoMeta } from "@/lib/conteudo/seo";
import { useState } from "react";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { ChevronDown, MessageCircle, HelpCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/faq")({
  head: () => ({
    ...seoMeta({
      title: "Perguntas Frequentes | Brizu",
      description:
        "Tira-dúvidas sobre o Brizu: teste grátis, lembretes de WhatsApp, sinal via Pix, segurança e mais.",
      path: "/faq",
    }),
    scripts: [
      {
        type: "application/ld+json",
        children: jsonLdSeguro({
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: FAQ.map((i) => ({
            "@type": "Question",
            name: i.q,
            acceptedAnswer: { "@type": "Answer", text: i.a },
          })),
        }),
      },
    ],
  }),
  component: FaqPage,
});

function FaqPage() {
  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col pt-20 transition-colors duration-300">
      <PublicHeader />
      <main className="flex-1">
        {/* Hero Section */}
        <section className="relative py-16 md:py-20 overflow-hidden bg-surface/30 transition-colors duration-300">
          <div className="container mx-auto px-4 relative z-10 text-center">
            {/* Linhas do título, iguais na Sora e na fonte de reserva (e2e fontes-reserva):
                abaixo de 640 px, duas ("Dúvidas" / "frequentes."), com a quebra escrita, porque
                a 30 px a frase inteira fica no limite dos 358 px da coluna e o balance decidia
                por fonte; de 640 px para cima, uma linha (a 48 px, desde 768, a frase ocupa
                perto de 550 px numa coluna de 736 ou mais). */}
            <h1 className="titulo-pagina mx-auto mb-8 max-w-4xl">
              Dúvidas <br className="sm:hidden" />
              <span className="text-gold-ink">frequentes.</span>
            </h1>
            <p className="mx-auto max-w-2xl text-lg leading-relaxed text-muted-foreground sm:text-xl">
              Encontre respostas rápidas para as principais perguntas sobre a plataforma e como
              transformar sua gestão.
            </p>
          </div>
        </section>

        {/* FAQ List */}
        <section className="py-24">
          <div className="container mx-auto px-4">
            <div className="max-w-3xl mx-auto space-y-4">
              {FAQ.map((item, i) => (
                <FaqItem key={i} {...item} />
              ))}
            </div>

            {/* Still have questions */}
            <div
              data-conferido="faq-final"
              className="mt-20 text-center bg-primary rounded-[3rem] p-12 relative overflow-hidden max-w-4xl mx-auto"
            >
              <div className="relative z-10">
                {/* dentro do bloco bg-primary: a cor de texto do próprio bloco (o coral sobre
                    marinho dava 2,78:1 e, no escuro, coral sobre coral 1,33:1) */}
                <div className="h-16 w-16 bg-primary-foreground/10 rounded-2xl flex items-center justify-center text-primary-foreground mx-auto mb-6">
                  <HelpCircle className="h-8 w-8" />
                </div>
                <h2 className="titulo-bloco mb-4 text-primary-foreground">Ainda com dúvidas?</h2>
                <p className="text-primary-foreground mb-8 text-lg">
                  Nosso time de consultores está pronto para te atender agora no WhatsApp.
                </p>
                <Button
                  asChild
                  size="lg"
                  className="bg-gold text-gold-foreground hover:bg-gold/90 font-black px-12 h-14"
                >
                  <Link to="/contato" className="flex items-center gap-2">
                    <MessageCircle className="h-5 w-5" /> Falar com Consultor
                  </Link>
                </Button>
              </div>
              <div className="absolute inset-0 opacity-10 bg-[url('/textures/carbon-fibre.png')]" />
            </div>
          </div>
        </section>
      </main>
      <PublicFooter />
    </div>
  );
}

function FaqItem({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Card
      className={cn(
        "border-border transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-300 overflow-hidden",
        open
          ? "bg-surface border-gold/30 shadow-xl -translate-y-1"
          : "bg-transparent hover:bg-surface/50 hover:shadow-md",
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-4 px-8 py-6 text-left group"
      >
        <span
          className={cn(
            "text-lg font-black tracking-tighter transition-colors",
            open ? "text-gold-ink" : "text-foreground",
          )}
        >
          {q}
        </span>
        <div
          className={cn(
            "h-8 w-8 rounded-full border border-border flex items-center justify-center transition-[color,background-color,border-color,box-shadow,opacity,transform]",
            open
              ? "bg-gold border-gold text-gold-foreground rotate-180"
              : "group-hover:border-gold group-hover:text-gold-ink",
          )}
        >
          <ChevronDown className="h-4 w-4" />
        </div>
      </button>
      <div
        className={cn(
          "grid transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-300 ease-in-out",
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="overflow-hidden">
          <div className="px-8 pb-8 text-muted-foreground leading-relaxed text-base">{a}</div>
        </div>
      </div>
    </Card>
  );
}
