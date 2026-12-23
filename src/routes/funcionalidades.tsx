import { createFileRoute, Link } from "@tanstack/react-router";
import { jsonLdSeguro, seoMeta } from "@/lib/conteudo/seo";
import { trilhaJsonLd } from "@/lib/conteudo/discoverability";
import { MARCA } from "@/lib/infra/marca";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { REAL_FEATURES, type FeatureMetadata } from "@/lib/plataforma/features-inventory";
import { m } from "framer-motion";
import { Store } from "lucide-react";
import { TRIAL_LABEL } from "@/lib/financeiro/billing/trial";
import { MovimentoSobDemanda } from "@/components/motion/movimento-sob-demanda";

export const Route = createFileRoute("/funcionalidades")({
  head: () => ({
    ...seoMeta({
      title: "Funcionalidades do Brizu | Menos falta e menos tempo no WhatsApp",
      description:
        "Lembrete no WhatsApp com confirmação por resposta, sinal via Pix contra falta sem aviso e agenda online em que o cliente marca sozinho. Veja as telas reais do Brizu.",
      path: "/funcionalidades",
    }),
    scripts: [
      {
        type: "application/ld+json",
        children: jsonLdSeguro(
          trilhaJsonLd(MARCA.origem, [
            { nome: "Brizu", caminho: "/" },
            { nome: "Funcionalidades", caminho: "/funcionalidades" },
          ]),
        ),
      },
    ],
  }),
  component: PaginaDeFuncionalidades,
});

const CORE_FEATURES = REAL_FEATURES.filter((f) => f.category === "CORE");
const MANAGEMENT_FEATURES = REAL_FEATURES.filter((f) => f.category === "MANAGEMENT");
const GROWTH_FEATURES = REAL_FEATURES.filter((f) => f.category === "GROWTH");
const EXPERIENCE_FEATURES = REAL_FEATURES.filter((f) => f.category === "EXPERIENCE");

/** A página com os recursos de animação sob demanda (dimensão 5, F5c). */
function PaginaDeFuncionalidades() {
  return (
    <MovimentoSobDemanda>
      <FeaturesPage />
    </MovimentoSobDemanda>
  );
}

function FeaturesPage() {
  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col pt-20 transition-colors duration-300">
      <PublicHeader />
      <main className="flex-1">
        {/* Hero Section */}
        <section
          data-conferido="funcionalidades-hero"
          className="relative py-16 md:py-20 overflow-hidden bg-primary text-primary-foreground"
        >
          <div className="absolute inset-0 opacity-10 bg-[url('/textures/cubes.png')]" />
          <div className="container mx-auto px-4 relative z-10 text-center">
            <h1 className="titulo-hero mx-auto mb-6 max-w-4xl text-primary-foreground">
              {/* G3: o título abre pela dor (falta e horário vago), não pelo nome do sistema.
                  As duas frases na mesma cor: a segunda a 80% lia como texto desligado. */}
              Menos falta. <br />
              Mais horário preenchido.
            </h1>
            {/* Só o que está ligado (G2): a Sofia volta a esta frase quando o I1
                (Sofia no WhatsApp) fechar. */}
            <p className="mx-auto max-w-2xl text-lg leading-relaxed text-primary-foreground/80 sm:text-xl">
              Controle sua agenda e cobre sinal via Pix para acabar com as faltas — tudo em uma
              única tela.
            </p>
            {/* O mesmo botão, texto e destino da home: quem chega por esta página
                começa o teste sem rolar até o fim. */}
            <div className="mt-8 flex justify-center">
              <Button asChild size="lg" className="bg-gold text-gold-foreground hover:bg-gold/90">
                <Link to="/login" search={{ cadastro: true }}>
                  <Store className="mr-2 h-5 w-5" aria-hidden="true" />
                  Testar grátis por {TRIAL_LABEL}
                </Link>
              </Button>
            </div>
          </div>
        </section>

        {/* Core Features */}
        <section className="py-24">
          <div className="container mx-auto px-4">
            <div className="text-center mb-16">
              <h2 className="titulo-secao">O coração do seu negócio</h2>
            </div>

            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 max-w-7xl mx-auto mb-24">
              {CORE_FEATURES.map((f, i) => (
                <FeatureCard key={f.id} feature={f} index={i} />
              ))}
            </div>

            {/* Management */}
            <div className="text-center mb-16">
              <h2 className="titulo-secao">Gestão do dia a dia</h2>
            </div>
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 max-w-7xl mx-auto mb-24">
              {MANAGEMENT_FEATURES.map((f, i) => (
                <FeatureCard key={f.id} feature={f} index={i} />
              ))}
            </div>

            {/* Growth & Experience */}
            <div className="grid md:grid-cols-2 gap-12 max-w-7xl mx-auto">
              <div>
                <div className="mb-8">
                  <h3 className="titulo-bloco">Fidelize e escalone</h3>
                </div>
                <div className="space-y-4">
                  {GROWTH_FEATURES.map((f, i) => (
                    <FeatureCard key={f.id} feature={f} small index={i} />
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-8">
                  <h3 className="titulo-bloco">Para o seu cliente</h3>
                </div>
                <div className="space-y-4">
                  {EXPERIENCE_FEATURES.map((f, i) => (
                    <FeatureCard key={f.id} feature={f} small index={i} />
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* CTA Section */}
        <section className="py-24 bg-primary text-primary-foreground relative overflow-hidden">
          <div className="container mx-auto px-4 text-center relative z-10">
            <h2 className="titulo-secao mb-8 text-primary-foreground">
              Pronto para elevar o nível?
            </h2>
            <div className="flex flex-wrap gap-4 justify-center">
              <Button
                asChild
                size="lg"
                className="bg-gold text-gold-foreground hover:bg-gold/90 font-bold px-8 transition-[color,background-color,border-color,box-shadow,opacity,transform] active:scale-95"
              >
                <Link to="/planos">Ver planos</Link>
              </Button>
              <Button
                asChild
                size="lg"
                className="bg-white text-marinho hover:bg-white/90 font-bold px-8 shadow-xl border border-white/15 transition-[color,background-color,border-color,box-shadow,opacity,transform] active:scale-95"
              >
                <Link to="/contato">Falar com consultor</Link>
              </Button>
            </div>
          </div>
        </section>

        {/* aviso dos dados ilustrativos: discreto, mas sempre na página */}
        <p
          data-conferido="funcionalidades-aviso-demonstracao"
          className="container mx-auto px-4 py-6 text-center text-xs text-muted-foreground"
        >
          As imagens são telas reais do painel, capturadas numa loja de demonstração com dados
          fictícios (clientes, agenda, conversas e valores inventados; o status do WhatsApp é
          simulado).
        </p>
      </main>
      <PublicFooter />
    </div>
  );
}

/**
 * Cards com captura REAL da tela do painel (public/funcionalidades/<id>.webp,
 * com <id>-640.webp para o celular),
 * feita na loja de demonstração local (scripts/demo/loja-demonstracao.sql: dados
 * fictícios, nenhum cliente real; status do WhatsApp simulado). Card
 * sem captura mostra só o ícone: nada de tela desenhada que o sistema não tem.
 */
const TELAS_REAIS = new Set([
  "agenda",
  "whatsapp",
  // a Sofia está "em breve" (features-inventory): sem foto de tela que sugira
  // que já funciona
  "atendimento",
  "crm",
  "caixa",
  "financeiro",
  "comissoes",
  "estoque",
  "relatorios",
]);

function FeatureCard({
  feature: f,
  small = false,
  index = 0,
}: {
  feature: FeatureMetadata;
  small?: boolean;
  index?: number;
}) {
  const Icon = f.icon;

  if (small) {
    return (
      <m.div
        initial={{ opacity: 0, x: -20 }}
        whileInView={{ opacity: 1, x: 0 }}
        viewport={{ once: true }}
        transition={{ delay: index * 0.1 }}
      >
        <Card className="p-6 border-border bg-surface/30 hover:bg-surface/50 hover:border-gold/20 transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-300 group flex items-start gap-4 cursor-default">
          <div className="h-10 w-10 shrink-0 flex items-center justify-center rounded-xl bg-gold/10 text-gold-ink group-hover:scale-110 transition-transform">
            <Icon className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h3 className="titulo-cartao mb-1 group-hover:text-gold-ink transition-colors">
              {f.title}
            </h3>
            <p className="text-xs text-muted-foreground leading-relaxed">{f.description}</p>
          </div>
        </Card>
      </m.div>
    );
  }

  return (
    <m.div
      initial={{ opacity: 0, y: 20 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true }}
      transition={{ delay: index * 0.1 }}
    >
      <Card className="p-8 border-border bg-surface/50 hover:border-gold/30 transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-300 group overflow-hidden cursor-default h-full">
        <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-gold/10 text-gold-ink mb-6 group-hover:rotate-12 transition-transform">
          <Icon className="h-6 w-6" aria-hidden="true" />
        </div>

        <div className="relative mb-6 aspect-[16/10] overflow-hidden rounded-xl border border-border bg-muted">
          {TELAS_REAIS.has(f.id) ? (
            <img
              src={`/funcionalidades/${f.id}.webp`}
              srcSet={`/funcionalidades/${f.id}-640.webp 640w, /funcionalidades/${f.id}.webp 1280w`}
              sizes="(min-width: 1024px) 33vw, (min-width: 768px) 50vw, 100vw"
              alt={`Tela do painel do Brizu (loja de demonstração, dados fictícios): ${f.title}`}
              width={1280}
              height={800}
              loading="lazy"
              decoding="async"
              className="h-full w-full object-cover object-left-top"
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center p-4">
              <Icon className="mb-2 h-8 w-8 text-gold-ink" aria-hidden="true" />
              <div className="text-center text-xs font-bold text-muted-foreground">{f.title}</div>
            </div>
          )}
        </div>
        <h3 className="titulo-subsecao mb-3 group-hover:text-gold-ink transition-colors">
          {f.title}
        </h3>
        <p className="text-sm text-muted-foreground leading-relaxed">{f.description}</p>
      </Card>
    </m.div>
  );
}
