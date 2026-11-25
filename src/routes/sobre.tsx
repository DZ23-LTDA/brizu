import { createFileRoute, Link } from "@tanstack/react-router";
import { seoMeta } from "@/lib/seo";
import { Sparkles, Target, Heart } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";

export const Route = createFileRoute("/sobre")({
  head: () =>
    seoMeta({
      title: "Sobre o Brizu | Tecnologia Premium para Beleza e Bem-estar",
      description:
        "Conheça a história, missão e visão do Brizu: a plataforma definitiva para profissionalizar negócios de beleza e bem-estar com inteligência artificial.",
      path: "/sobre",
    }),
  component: AboutPage,
});

function AboutPage() {
  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col pt-20">
      <PublicHeader />
      <main className="flex-1">
        {/* Hero Section */}
        <section className="relative py-24 md:py-32 overflow-hidden">
          <div className="absolute inset-0 z-0">
            <img
              src="/marketing/brizu/sobre-hero.webp"
              className="w-full h-full object-cover opacity-20 grayscale"
              alt=""
              loading="eager"
              width={2070}
              height={1380}
            />
            <div className="absolute inset-0 bg-gradient-to-b from-background via-background/90 to-background" />
          </div>

          <div className="container mx-auto px-4 relative z-10 text-center">
            <Badge className="bg-gold/10 text-gold-ink hover:bg-gold/20 mb-6 uppercase tracking-[0.2em] text-[10px] font-black border-gold/20 py-1.5 px-4">
              NOSSA HISTÓRIA
            </Badge>
            <h1 className="text-5xl md:text-7xl font-black tracking-tighter mb-8 leading-none max-w-4xl mx-auto">
              Tecnologia premium para{" "}
              <span className="text-gold-ink italic">negócios de beleza e bem-estar.</span>
            </h1>
            <p className="text-xl text-muted-foreground max-w-2xl mx-auto leading-relaxed">
              Nascemos da necessidade de profissionalizar a gestão no Brasil, unindo o cuidado com
              as pessoas ao poder da inteligência artificial.
            </p>
          </div>
        </section>

        {/* Content Section */}
        <section className="py-24 bg-surface/30">
          <div className="container mx-auto px-4">
            <div className="grid md:grid-cols-2 gap-16 items-center max-w-6xl mx-auto">
              <div className="space-y-8">
                <div className="prose prose-neutral dark:prose-invert max-w-none text-lg leading-relaxed text-muted-foreground">
                  <p>
                    A <strong className="text-foreground font-black">Brizu</strong> é uma plataforma
                    brasileira que combina agenda inteligente, WhatsApp automático, IA
                    conversacional e gestão financeira em um único produto, pensado para salões,
                    barbearias, clínicas, estúdios, academias e escolas que querem crescer sem
                    perder o controle.
                  </p>
                  <p>
                    Atendemos donos que cansaram de planilhas, lembretes manuais e perda de cliente
                    por no-show. Nossa proposta é simples: tecnologia que aumenta o faturamento,
                    reduz o trabalho operacional e encanta o cliente final.
                  </p>
                </div>

                <div className="flex flex-wrap gap-4 pt-4">
                  <Button
                    asChild
                    size="lg"
                    className="bg-gold text-gold-foreground hover:bg-gold/90 font-black uppercase tracking-widest px-8"
                  >
                    <Link to="/funcionalidades">Ver funcionalidades</Link>
                  </Button>
                  <Button
                    asChild
                    variant="outline"
                    size="lg"
                    className="border-gold/20 hover:bg-gold/10 px-8 font-bold uppercase tracking-widest"
                  >
                    <Link to="/contato">Falar com a gente</Link>
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-4">
                  <img
                    src="/marketing/brizu/sobre-estetica.webp"
                    className="rounded-2xl w-full aspect-[3/4] object-cover border border-white/5"
                    alt="Esteticista fazendo limpeza de pele em uma cliente"
                    loading="lazy"
                    width={800}
                    height={1067}
                  />
                  <img
                    src="/marketing/brizu/sobre-unhas.webp"
                    className="rounded-2xl w-full aspect-square object-cover border border-white/5"
                    alt="Manicure pintando as unhas de uma cliente em tom coral"
                    loading="lazy"
                    width={800}
                    height={800}
                  />
                </div>
                <div className="space-y-4 pt-8">
                  <img
                    src="/marketing/brizu/sobre-pilates.webp"
                    className="rounded-2xl w-full aspect-square object-cover border border-white/5"
                    alt="Instrutora orientando aluna no aparelho de pilates"
                    loading="lazy"
                    width={800}
                    height={800}
                  />
                  <img
                    src="/marketing/brizu/sobre-salao.webp"
                    className="rounded-2xl w-full aspect-[3/4] object-cover border border-white/5"
                    alt="Cabeleireira finalizando o cabelo cacheado de uma cliente"
                    loading="lazy"
                    width={800}
                    height={1067}
                  />
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Vision Section */}
        <section className="py-24 border-y border-white/5">
          <div className="container mx-auto px-4">
            <div className="grid gap-8 md:grid-cols-3 max-w-6xl mx-auto">
              <AboutCard
                icon={Target}
                title="Missão"
                desc="Profissionalizar negócios de beleza e bem-estar com tecnologia acessível, inteligente e premium."
              />
              <AboutCard
                icon={Sparkles}
                title="Visão"
                desc="Ser a plataforma de referência da beleza no Brasil até 2030."
              />
              <AboutCard
                icon={Heart}
                title="Valores"
                desc="Excelência, transparência, foco no cliente e inovação contínua."
              />
            </div>
          </div>
        </section>
      </main>
      <PublicFooter />
    </div>
  );
}

function AboutCard({
  icon: Icon,
  title,
  desc,
}: {
  icon: typeof Target;
  title: string;
  desc: string;
}) {
  return (
    <Card className="rounded-[2rem] border-border bg-surface/50 p-8 group hover:border-gold/30 transition-all duration-500">
      <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-gold/10 text-gold-ink group-hover:scale-110 transition-transform">
        <Icon className="h-6 w-6" />
      </div>
      <h2 className="mt-6 text-xl font-black uppercase tracking-tighter">{title}</h2>
      <p className="mt-3 text-sm text-muted-foreground leading-relaxed">{desc}</p>
    </Card>
  );
}
