import { MARCA } from "@/lib/infra/marca";
import { linkWhatsApp } from "@/lib/comum/format";
import { createFileRoute } from "@tanstack/react-router";
import { buscaDoContato } from "@/lib/comum/buscas-das-rotas";
import { jsonLdSeguro, seoMeta } from "@/lib/conteudo/seo";
import { trilhaJsonLd } from "@/lib/conteudo/discoverability";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { VitrineCabecalho, VitrineRodape } from "@/components/vitrine/vitrine-isolada";
import { getIdentidadeDaLojaPublicada } from "@/lib/loja/barber-catalog.server";
import { Phone, Mail, MapPin, MessageCircle, Clock, ShieldCheck, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { MARKETING_IMAGES } from "@/data/marketing-assets";

/*
 * `?assunto=` chega desta página vinda do perfil público do catálogo, no link
 * "Solicitar correção ou remoção de informações" (barbearia.$slug.tsx). Antes o
 * parâmetro era simplesmente ignorado: a pessoa clicava no controle de LGPD,
 * caía numa página genérica e tinha que redigir tudo de novo, sem nem saber se
 * o pedido chegaria ao lugar certo. Agora o assunto é exibido e vai embutido no
 * WhatsApp e no e-mail — o controle passa a levar a pessoa até o fim.
 *
 * `?loja=<slug>` (R086) vem do mesmo link: com uma loja publicada, o cabeçalho é o da
 * vitrine daquela loja e o rodapé é o mínimo, sem a navegação do diretório. O conteúdo
 * continua sendo o contato do Brizu (o pedido de correção vem para nós). Loja ausente,
 * inexistente ou falha na leitura: a página de sempre, sem erro.
 */
export const Route = createFileRoute("/contato")({
  validateSearch: buscaDoContato,
  loaderDeps: ({ search }) => ({ loja: search.loja }),
  loader: async ({ deps }) => {
    if (!deps.loja) return { loja: null };
    const loja = await getIdentidadeDaLojaPublicada({ data: { slug: deps.loja } }).catch(
      (erro: unknown) => {
        console.error("[contato] identidade da loja falhou", { slug: deps.loja, erro });
        return null;
      },
    );
    return { loja };
  },
  head: () => ({
    ...seoMeta({
      title: "Contato | Brizu — Fale com nossa Equipe",
      description:
        "Entre em contato com o Brizu. Tire suas dúvidas, peça uma demo ou suporte via WhatsApp, e-mail ou telefone.",
      path: "/contato",
    }),
    scripts: [
      {
        type: "application/ld+json",
        children: jsonLdSeguro(
          trilhaJsonLd(MARCA.origem, [
            { nome: "Brizu", caminho: "/" },
            { nome: "Contato", caminho: "/contato" },
          ]),
        ),
      },
    ],
  }),
  component: ContactPage,
});

function ContactPage() {
  const { assunto } = Route.useSearch();
  const { loja } = Route.useLoaderData();
  const waMsg = assunto
    ? `Olá! Vim pelo site Brizu. Assunto: ${assunto} [origem:BRIZU]`
    : "Olá! Vim pelo site Brizu e gostaria de atendimento. [origem:BRIZU]";
  const waHref = linkWhatsApp(MARCA.whatsappSuporte, waMsg);
  const mailHref = assunto
    ? `mailto:${MARCA.emailContato}?subject=${encodeURIComponent(assunto)}`
    : `mailto:${MARCA.emailContato}`;

  return (
    <div
      className={`min-h-screen bg-background text-foreground flex flex-col ${loja ? "" : "pt-20"}`}
    >
      {loja ? (
        <VitrineCabecalho loja={{ nome: loja.nome, href: `/${loja.slug}` }} />
      ) : (
        <PublicHeader />
      )}
      <main className="flex-1">
        {/* Hero Section */}
        <section data-conferido="contato-hero" className="relative py-24 md:py-32 overflow-hidden">
          <div className="absolute inset-0 z-0">
            <ResponsiveImage
              src={MARKETING_IMAGES.BARBER_CUTTING}
              className="w-full h-full object-cover opacity-10 grayscale"
              alt=""
              width={1920}
              height={1080}
            />
            <div className="absolute inset-0 bg-gradient-to-b from-background via-background/80 to-background" />
          </div>

          <div className="container mx-auto px-4 relative z-10 text-center">
            <h1 className="text-5xl md:text-7xl font-black tracking-tighter mb-8 leading-none max-w-4xl mx-auto">
              Estamos aqui para <span className="text-gold-ink">ajudar seu negócio.</span>
            </h1>
            <p className="text-xl text-muted-foreground max-w-2xl mx-auto leading-relaxed">
              Tire dúvidas, agende uma demonstração personalizada ou solicite suporte técnico
              especializado.
            </p>
            {assunto && (
              <div
                role="status"
                className="mx-auto mt-8 max-w-2xl rounded-lg border border-gold/30 bg-gold/5 p-4 text-left"
              >
                <p className="text-xs font-black text-gold-ink">Assunto do seu contato</p>
                <p className="mt-1 text-sm text-foreground">{assunto}</p>
                <p className="mt-2 text-xs text-muted-foreground">
                  Já deixamos esse assunto preenchido no WhatsApp e no e-mail abaixo. É só enviar.
                </p>
              </div>
            )}
          </div>
        </section>

        {/* Contact Grid */}
        <section className="py-24">
          <div className="container mx-auto px-4">
            <div className="grid gap-8 md:grid-cols-2 lg:grid-cols-3 max-w-7xl mx-auto">
              <ContactCard
                icon={MessageCircle}
                title="WhatsApp"
                value="+55 61 98100-3000"
                desc="Atendimento rápido e direto para dúvidas comerciais."
                href={waHref}
                actionText="Iniciar Conversa"
              />
              <ContactCard
                icon={Mail}
                title="E-mail"
                value={MARCA.emailContato}
                desc="Para propostas personalizadas e questões administrativas."
                href={mailHref}
                actionText="Enviar E-mail"
              />
              <ContactCard
                icon={Phone}
                title="Telefone"
                value="+55 61 98100-3000"
                desc="Suporte por voz de segunda a sexta, em horário comercial."
                href="tel:+5561981003000"
                actionText="Ligar Agora"
              />
            </div>
          </div>
        </section>

        {/* Info & Location Section */}
        <section className="py-24 bg-surface border-y border-border">
          <div className="container mx-auto px-4">
            <div className="grid md:grid-cols-2 gap-16 items-start max-w-6xl mx-auto">
              <div className="space-y-8">
                <div>
                  <h2 className="text-2xl font-black tracking-tighter mb-4">Informações Legais</h2>
                  <div className="space-y-2 text-muted-foreground text-sm font-bold">
                    <p className="text-foreground">Brizu</p>
                    <p>LEANDRO MARCOS PRADO LTDA</p>
                    <p>CNPJ 64.339.333/0001-22</p>
                  </div>
                </div>

                <div className="space-y-4">
                  <div className="flex items-start gap-4">
                    <MapPin className="h-6 w-6 text-gold-ink shrink-0" />
                    <div>
                      <p className="font-black text-foreground text-xs mb-1">Localização</p>
                      <p className="text-muted-foreground text-sm font-bold">
                        Águas Lindas de Goiás — GO, Brasil
                      </p>
                    </div>
                  </div>
                  <div className="flex items-start gap-4">
                    <Clock className="h-6 w-6 text-gold-ink shrink-0" />
                    <div>
                      <p className="font-black text-foreground text-xs mb-1">
                        Horário de Atendimento
                      </p>
                      <p className="text-muted-foreground text-sm font-bold">
                        Segunda a Sábado, 09h às 18h
                      </p>
                    </div>
                  </div>
                </div>

                <div className="pt-4">
                  <Badge
                    variant="outline"
                    className="border-status-sucesso/30 text-status-sucesso-fg gap-2 px-3 py-1 font-black text-xs"
                  >
                    <ShieldCheck className="h-3 w-3" /> LGPD COMPLIANT
                  </Badge>
                </div>
              </div>

              <Card className="p-8 border-border bg-background rounded-[2rem] shadow-2xl relative overflow-hidden group">
                <div className="relative z-10 text-center md:text-left">
                  <h2 className="text-2xl font-black tracking-tighter mb-2 text-gold-ink">
                    Agende uma Demo
                  </h2>
                  <p className="text-muted-foreground mb-8 text-sm font-medium">
                    Um especialista mostrará como o Brizu pode transformar sua empresa em 15
                    minutos.
                  </p>

                  <div className="space-y-4">
                    <Button
                      asChild
                      className="w-full bg-gold text-gold-foreground hover:bg-gold/90 font-black h-14"
                    >
                      <a
                        href={linkWhatsApp(
                          MARCA.whatsappSuporte,
                          "Olá! Vim pelo site Brizu e quero uma demonstração. [origem:BRIZU]",
                        )}
                      >
                        Marcar Horário
                      </a>
                    </Button>
                    <p className="text-xs text-center text-muted-foreground font-black">
                      Sem compromisso · Apresentação 100% online
                    </p>
                  </div>
                </div>
                <div className="absolute -bottom-10 -right-10 w-40 h-40 bg-gold/5 rounded-full blur-3xl" />
              </Card>
            </div>
          </div>
        </section>
      </main>
      {loja ? <VitrineRodape /> : <PublicFooter />}
    </div>
  );
}

function ContactCard({
  icon: Icon,
  title,
  value,
  desc,
  href,
  actionText,
}: {
  icon: React.ElementType;
  title: string;
  value: string;
  desc: string;
  href: string;
  actionText: string;
}) {
  return (
    <Card className="p-10 border-border bg-surface rounded-[2.5rem] hover:border-gold/30 transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-500 group flex flex-col h-full">
      <div className="h-14 w-14 rounded-2xl bg-gold/10 text-gold-ink flex items-center justify-center mb-8 group-hover:scale-110 transition-transform">
        <Icon className="h-7 w-7" />
      </div>
      <h2 className="text-xs font-black text-gold-ink mb-2">{title}</h2>
      <div className="text-xl font-black text-foreground mb-4 leading-tight">{value}</div>
      <p className="text-sm text-muted-foreground leading-relaxed mb-8 flex-1 font-medium">
        {desc}
      </p>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="flex items-center gap-2 text-foreground font-black text-xs any-pointer-coarse:min-h-11"
      >
        {actionText}{" "}
        <ChevronRight className="h-4 w-4 text-gold-ink transition-transform group-hover:translate-x-1 motion-reduce:transition-none" />
      </a>
    </Card>
  );
}
