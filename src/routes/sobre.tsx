import { createFileRoute, Link } from "@tanstack/react-router";
import { seoMeta } from "@/lib/conteudo/seo";
import { Sparkles, Target, Heart } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";

export const Route = createFileRoute("/sobre")({
  head: () =>
    seoMeta({
      title: "Sobre o Brizu | Agenda, sinal via Pix e lembretes no WhatsApp",
      description:
        "Conheça o Brizu: agenda online, sinal via Pix contra falta, lembretes automáticos no WhatsApp, caixa e comissões para negócios de beleza e bem-estar.",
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
        <section data-conferido="sobre-hero" className="relative py-24 md:py-32 overflow-hidden">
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
            {/* De md (768 px, 48 px) em diante as quebras são explícitas: deixadas ao
                text-wrap: balance, de 1024 px em diante o título ia em 2 linhas com a primeira a
                0,5% da borda da coluna de 896 px ("Sinal via Pix e lembretes no WhatsApp", 891
                px na Sora), e a troca da reserva pela Sora podia mudar a quebra. Linhas fixas, a
                mais longa com 631 px na Sora e 629 na reserva Arial: 86% da coluna a 768 px e
                70% a 1024. Abaixo de md o título corre solto, como os outros. */}
            <h1 className="titulo-pagina mx-auto mb-8 max-w-4xl">
              Sinal via Pix e lembretes no <br className="hidden md:block" />
              WhatsApp para{" "}
              <span className="text-gold-ink">
                negócios <br className="hidden md:block" />
                de beleza e bem-estar.
              </span>
            </h1>
            <p className="text-xl text-muted-foreground max-w-2xl mx-auto leading-relaxed">
              Nascemos da necessidade de profissionalizar a gestão no Brasil: menos falta sem aviso,
              menos horário vago e menos tempo confirmando cliente no WhatsApp.
            </p>
          </div>
        </section>

        {/* Content Section */}
        <section className="py-24 bg-surface/30">
          <div className="container mx-auto px-4">
            <div className="grid md:grid-cols-2 gap-16 items-center max-w-6xl mx-auto">
              <div className="space-y-8">
                <div className="prose prose-neutral dark:prose-invert max-w-none text-lg leading-relaxed text-muted-foreground">
                  {/* No celular a medida fica em 333,5 px: a 18 px o espaço da Liberation
                      (reserva do Linux) arredonda para 6 px e o da Inter para 5 px, e na
                      largura cheia (358 px em 390) a quinta linha encostava na borda e
                      quebrava diferente na troca de fonte. Nesta medida as duas fontes
                      quebram nas mesmas 8 linhas com 3,5 px de folga ou mais, medido
                      palavra por palavra no CI (workflow de medida, run 50095873982). */}
                  <p className="max-w-[333.5px] sm:max-w-none">
                    A <strong className="text-foreground font-bold">Brizu</strong> é uma plataforma
                    brasileira que combina agenda inteligente, sinal via Pix, lembretes automáticos
                    no WhatsApp e gestão financeira em um único produto, pensado para salões,
                    barbearias, clínicas e estúdios que querem crescer sem perder o controle.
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
                    className="bg-gold text-gold-foreground hover:bg-gold/90 font-bold px-8"
                  >
                    <Link to="/funcionalidades">Ver funcionalidades</Link>
                  </Button>
                  <Button
                    asChild
                    variant="outline"
                    size="lg"
                    className="border-gold/20 hover:bg-gold/10 px-8 font-bold"
                  >
                    <Link to="/contato">Falar com a gente</Link>
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-4">
                  <img
                    src="/marketing/brizu/sobre-estetica.webp"
                    className="revela rounded-2xl w-full aspect-[3/4] object-cover border border-white/5"
                    alt="Esteticista fazendo limpeza de pele em uma cliente"
                    loading="lazy"
                    width={800}
                    height={1067}
                  />
                  <img
                    src="/marketing/brizu/sobre-unhas.webp"
                    className="revela rounded-2xl w-full aspect-square object-cover border border-white/5"
                    alt="Manicure pintando as unhas de uma cliente em tom coral"
                    loading="lazy"
                    width={800}
                    height={800}
                  />
                </div>
                <div className="space-y-4 pt-8">
                  <img
                    src="/marketing/brizu/massagem.webp"
                    className="revela rounded-2xl w-full aspect-square object-cover border border-white/5"
                    alt="Massagista fazendo massagem com pedras quentes em uma cliente"
                    loading="lazy"
                    width={600}
                    height={745}
                  />
                  <img
                    src="/marketing/brizu/sobre-salao.webp"
                    className="revela rounded-2xl w-full aspect-[3/4] object-cover border border-white/5"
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
                desc="Profissionalizar negócios de beleza e bem-estar com agenda online, sinal via Pix contra falta e lembretes automáticos no WhatsApp, as mesmas funções em todo plano."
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
    <Card className="revela rounded-[2rem] border-border bg-surface/50 p-8 group hover:border-gold/30 transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-500">
      <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-gold/10 text-gold-ink group-hover:scale-110 transition-transform">
        <Icon className="h-6 w-6" />
      </div>
      <h2 className="titulo-subsecao mt-6">{title}</h2>
      <p className="mt-3 text-sm text-muted-foreground leading-relaxed">{desc}</p>
    </Card>
  );
}
