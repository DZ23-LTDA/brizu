import { createFileRoute, Link } from "@tanstack/react-router";
import { TRIAL_LABEL } from "@/lib/billing/trial";
import { seoMeta } from "@/lib/seo";
import { useState } from "react";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { ChevronDown, Plus, Minus, MessageCircle, HelpCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

const FAQ: { q: string; a: string }[] = [
  {
    q: "O DZ23 Barber é realmente grátis para testar?",
    a: `Sim. Você tem ${TRIAL_LABEL} de acesso total a todos os recursos (incluindo IA Sofia) sem precisar cadastrar cartão de crédito. É tempo suficiente para ver o no-show cair e o faturamento subir.`,
  },
  {
    q: "Preciso instalar algum aplicativo no computador?",
    a: "Não. O DZ23 Barber é 100% em nuvem. Você acessa pelo navegador de qualquer dispositivo (PC, Mac, Tablet ou Celular). Para seu celular, você pode instalar o atalho na tela inicial como um PWA.",
  },
  {
    q: "Os lembretes de WhatsApp têm custo extra?",
    a: "Não. Diferente de outros sistemas, nossa integração de WhatsApp já está inclusa nos planos, permitindo envios automáticos e ilimitados de confirmações e lembretes.",
  },
  {
    q: "Como funciona o atendimento da IA Sofia?",
    a: "A Sofia é uma IA treinada especificamente para barbearias. Ela entende mensagens de texto e áudio no WhatsApp, consulta sua agenda em tempo real, negocia horários e confirma o agendamento sozinha.",
  },
  {
    q: "Posso cancelar a assinatura quando quiser?",
    a: "Com certeza. Não acreditamos em fidelidade forçada. Você pode cancelar sua assinatura a qualquer momento diretamente pelo painel administrativo, sem multas ou burocracia.",
  },
  {
    q: "Meus dados estão seguros na plataforma?",
    a: "Segurança é prioridade máxima. Usamos criptografia SSL de nível bancário, isolamento de dados por barbearia (RLS) e backups automáticos diários. Seus dados e os dados de seus clientes estão protegidos seguindo a LGPD.",
  },
  {
    q: "A DZ23 aceita pagamentos via PIX?",
    a: "Sim. Temos integração nativa para pagamentos online via PIX e Cartão de Crédito, com taxas competitivas e conciliação automática no seu caixa.",
  },
  {
    q: "Como funciona a migração de outros sistemas?",
    a: "Nossa equipe faz a migração gratuita dos seus dados de clientes e serviços. Basta nos enviar um relatório em Excel ou CSV do seu sistema antigo e nós cuidamos do resto.",
  },
];

export const Route = createFileRoute("/faq")({
  head: () => ({
    ...seoMeta({
      title: "Perguntas Frequentes | DZ23 Barber",
      description:
        "Tira-dúvidas sobre a DZ23 Barber: teste grátis, lembretes de WhatsApp, IA Sofia, segurança e mais.",
      path: "/faq",
    }),
    scripts: [
      {
        type: "application/ld+json",
        children: JSON.stringify({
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
        <section className="relative py-24 md:py-32 overflow-hidden bg-surface/30 transition-colors duration-300">
          <div className="container mx-auto px-4 relative z-10 text-center">
            <Badge className="bg-gold/10 text-gold-ink mb-6 uppercase tracking-[0.2em] text-[10px] font-black border-gold/20 py-1.5 px-4">
              CENTRAL DE AJUDA
            </Badge>
            <h1 className="text-5xl md:text-7xl font-black tracking-tighter mb-8 leading-none max-w-4xl mx-auto">
              Dúvidas <span className="text-gold-ink italic">frequentes.</span>
            </h1>
            <p className="text-xl text-muted-foreground max-w-2xl mx-auto leading-relaxed">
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
            <div className="mt-20 text-center bg-primary rounded-[3rem] p-12 relative overflow-hidden max-w-4xl mx-auto">
              <div className="relative z-10">
                <div className="h-16 w-16 bg-gold/20 rounded-2xl flex items-center justify-center text-gold-ink mx-auto mb-6">
                  <HelpCircle className="h-8 w-8" />
                </div>
                <h3 className="text-3xl font-black text-primary-foreground mb-4 uppercase tracking-tighter">
                  Ainda com dúvidas?
                </h3>
                <p className="text-primary-foreground/80 mb-8 text-lg">
                  Nosso time de consultores está pronto para te atender agora no WhatsApp.
                </p>
                <Button
                  asChild
                  size="lg"
                  className="bg-gold text-gold-foreground hover:bg-gold/90 font-black uppercase tracking-widest px-12 h-14"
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
        "border-border transition-all duration-300 overflow-hidden",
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
            "text-lg font-black uppercase tracking-tighter transition-colors",
            open ? "text-gold-ink" : "text-foreground",
          )}
        >
          {q}
        </span>
        <div
          className={cn(
            "h-8 w-8 rounded-full border border-border flex items-center justify-center transition-all",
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
          "grid transition-all duration-300 ease-in-out",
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
