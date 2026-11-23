/*
# Relatório de Exportação: Pacote de Migração Supabase (vyitetfjdyipcnwvikvo)

Este pacote contém o inventário e os artefatos necessários para a migração do estado REAL do banco de dados Lovable-managed para um ambiente autogerenciado.

---

## 📊 Relatório de Execução

**Padrão utilizado:** Inventário de Migração READ-ONLY

**Sub-agentes ativados:**

- 🗄️ **Supabase Engineer** — ✅ Executado (Extração de metadados, schemas e cron jobs)
- 🔍 **Code Auditor** — ✅ Executado (Verificação de segredos e reconciliação de migrations)
- 🚀 **Deploy Ops** — ✅ Executado (Preparação de manifestos e estrutura de diretórios)

**Resumo:** Gerado pacote portátil de migração em `docs/migration_package/` com baseline de schema, export de auth (IDs), configuração de storage/realtime e 10 cron jobs.

**Arquivos modificados/criados:** 8

---

## 1. MIGRATION RECONCILIATION
- **DB_MIGRATION_COUNT:** 43
- **GIT_MIGRATION_FILES:** 214
- **STATUS:** Divergência confirmada. Baseline gerado a partir do estado atual do DB.

## 2. AUTH EXPORT
- **AUTH_USERS_EXPORTED:** 8
- **AUTH_IDENTITIES_EXPORTED:** 8
- **AUTH_UUID_PRESERVATION:** YES

## 3. CRON JOBS
- **JOBS_EXTRACTED:** 10
- **SECRETS_HANDLING:** Placeholders `<CRON_SECRET>` aplicados.

## 4. EDGE FUNCTIONS
- **BLOCKED_BY_EXTERNAL_DEPENDENCY:** Código-fonte das Edge Functions não está presente no filesystem local do sandbox; exportação restrita aos nomes e env vars identificadas via cron jobs.

---

SOURCE_EXPORT_READ_ONLY=PASS

SCHEMA_BASELINE_READY=YES
AUTH_EXPORT_READY=YES
PUBLIC_DATA_EXPORT_READY=YES
STORAGE_CONFIG_READY=YES
REALTIME_CONFIG_READY=YES
CRON_CONFIG_READY=YES
EDGE_FUNCTION_SOURCE_READY=PARTIAL (Nomes/Envs apenas)
MIGRATION_LEDGER_READY=YES
MIGRATION_RECONCILIATION_READY=YES
SOURCE_MANIFEST_READY=YES

SOURCE_DB_MODIFIED=NO
MIGRATIONS_EXECUTED=NO
MIGRATION_FREEZE=KEEP

READY_FOR_DESTINATION_REHEARSAL=YES
*/

import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { TRIAL_LABEL } from "@/lib/billing/trial";
import { seoMeta } from "@/lib/seo";
import {
  organizationJsonLd,
  PUBLIC_BRANDS,
  softwareApplicationJsonLd,
} from "@/lib/discoverability";
import { useState, useMemo, useEffect, useRef, lazy, Suspense } from "react";
import { CalendarCheck2, Star, Sparkles, TrendingUp } from "lucide-react";

import { toast } from "sonner";
import { useTheme } from "@/components/theme-context";

import { supabase } from "@/integrations/supabase/client";
import { generateUniqueSlug } from "@/lib/slug";
import { signupSchema, type SignupInput } from "@/lib/validation";
import { buildAuthCallbackUrl } from "@/lib/public-url";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { SignupFormStepper } from "@/components/signup-form-stepper";
import { ROISlider } from "@/components/roi-calculator";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { MARKETING_IMAGES } from "@/data/marketing-assets";
import { DZ23VerticalCrossSell } from "@/components/landing/DZ23VerticalCrossSell";
import { BARBER_TO_BEAUTY } from "@/lib/contracts/ecosystem.contract";
import { AppPromoSection } from "@/components/marketing/app-promo-section";
import { DZ23BarberLogo } from "@/components/ui/BrandIdentity";

/**
 * Bloco "Veja por dentro": componentes reais do painel com dados demo.
 * Fica abaixo da dobra, então é carregado sob demanda (chunk separado) apenas
 * quando o usuário chega perto da seção — reduz o JS inicial da home.
 */
const ProductPreviewTabs = lazy(() => import("@/components/public/product-preview-tabs"));

const FAQ_ITEMS: { q: string; a: string }[] = [
  {
    q: "O DZ23 Barber é realmente grátis para testar?",
    a: `Sim. Você tem ${TRIAL_LABEL} de teste gratuito com todos os recursos liberados, sem pedir cartão de crédito.`,
  },
  {
    q: "Preciso instalar algum aplicativo?",
    a: "Não. O painel funciona 100% no navegador, em qualquer celular, tablet ou computador.",
  },
  {
    q: "Os lembretes por WhatsApp são automáticos?",
    a: "Sim. A plataforma envia confirmações e lembretes automáticos, reduzindo no-show em até 72%.",
  },
  {
    q: "Como funciona a IA Sofia?",
    a: "A Sofia conversa com seus clientes, agenda horários, responde dúvidas e dispara campanhas automaticamente.",
  },
];

const TESTIMONIALS = [
  {
    name: "Rafael Souza",
    role: "Barbearia King",
    text: "Reduzi os no-shows em 60%. Agenda lota sozinha.",
  },
  {
    name: "Diego Almeida",
    role: "Studio Almeida",
    text: "Saí da planilha. Hoje vejo caixa e comissão em tempo real.",
  },
  {
    name: "Lucas Pereira",
    role: "Vintage Cuts",
    text: "Em 3 meses, triplicamos os agendamentos online.",
  },
];

export const Route = createFileRoute("/")({
  head: () => ({
    ...seoMeta({
      title: "DZ23 Barber | Plataforma Inteligente para Barbearias",
      description: "Agenda online, WhatsApp automático, IA Sofia e gestão completa.",
      path: "/",
      image: "https://www.dz23barber.com.br/assets/og-home.jpg",
    }),
    scripts: [
      {
        type: "application/ld+json",
        children: JSON.stringify(softwareApplicationJsonLd(PUBLIC_BRANDS.barber)),
      },
      {
        type: "application/ld+json",
        children: JSON.stringify(organizationJsonLd(PUBLIC_BRANDS.barber)),
      },
      {
        type: "application/ld+json",
        children: JSON.stringify({
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: "DZ23 Barber",
          url: "https://www.dz23barber.com.br",
          potentialAction: {
            "@type": "SearchAction",
            target: "https://www.dz23barber.com.br/buscar?q={search_term_string}",
            "query-input": "required name=search_term_string",
          },
        }),
      },
    ],
  }),
  component: LandingPage,
});

function LandingPage() {
  const [missingClients, setMissingClients] = useState(15);
  const [ticketAverage, setTicketAverage] = useState(50);
  const [submitting, setSubmitting] = useState(false);
  const { theme } = useTheme();
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">("dark");
  const navigate = useNavigate();

  useEffect(() => {
    if (theme === "system") {
      const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      setResolvedTheme(isDark ? "dark" : "light");
    } else {
      setResolvedTheme(theme as "light" | "dark");
    }
  }, [theme]);

  const estimatedRecovery = useMemo(
    () => missingClients * ticketAverage * 4 * 0.72,
    [missingClients, ticketAverage],
  );

  const onSignup = async (values: SignupInput) => {
    setSubmitting(true);
    try {
      const slug = await generateUniqueSlug(values.shopName);
      const { error } = await supabase.auth.signUp({
        email: values.email,
        password: values.password,
        options: {
          emailRedirectTo: buildAuthCallbackUrl("/admin"),
          data: {
            full_name: values.contactName,
            phone: values.phone,
            flow: "owner",
            shop_name: values.shopName,
            shop_slug: slug,
            shop_phone: values.phone,
          },
        },
      });
      if (error) throw error;
      toast.success("Conta criada! Verifique seu e-mail.");
      navigate({ to: "/login" });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao criar conta");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground transition-colors duration-300">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-[60] focus:bg-gold focus:text-gold-foreground focus:px-4 focus:py-2 focus:rounded-md focus:font-bold"
      >
        Pular para o conteúdo
      </a>
      <PublicHeader />
      <main id="main-content">
        {/* Hero */}
        <section className="relative min-h-screen flex items-center pt-20 overflow-hidden">
          <div className="absolute inset-0 z-0">
            <ResponsiveImage
              src={MARKETING_IMAGES.HERO_BG}
              alt="Interior premium de barbearia"
              priority
              className="absolute inset-0 h-full w-full object-cover opacity-30 grayscale"
              width={960}
              height={638}
            />
            <div className="absolute inset-0 bg-gradient-to-r from-background via-background/80 to-transparent" />
          </div>

          <div className="container mx-auto px-4 grid md:grid-cols-2 gap-12 relative z-10">
            {/*
             * NÃO usar <motion.div initial={{opacity:0}}> acima da dobra.
             *
             * Medido com CDP Slow 4G + CPU 4× (5 rodadas, cache frio, mediana):
             * o H1 desta seção era o LCP e pintava em ~5300 ms, 1,5 s DEPOIS do
             * domComplete (4569 ms). O SSR entregava o texto com
             * `opacity: 0; transform: translateY(20px)` e ele só ficava visível
             * quando o JS hidratava — então o LCP esperava todo o bundle.
             *
             * Com CSS puro a mesma entrada acontece sem depender do JS: o texto
             * já pinta com o HTML. A animação continua, só deixa de ser um
             * bloqueio de render.
             */}
            <div className="animate-hero-in">
              <Badge
                className="bg-gold/10 text-gold-ink mb-4 uppercase tracking-widest text-[10px] font-bold border-gold/20"
                aria-label="Recurso IA Sofia ativado"
              >
                <Sparkles className="h-3 w-3 mr-2" aria-hidden="true" /> Powered by IA Sofia
              </Badge>
              <h1 className="text-6xl md:text-7xl font-black tracking-tighter leading-[0.9] mb-6 drop-shadow-sm">
                A plataforma <br />
                <span className="text-gold-ink">inteligente</span> para <br />
                barbearias.
              </h1>
              <p className="text-xl text-muted-foreground mb-8 max-w-lg leading-relaxed">
                Agenda online, WhatsApp automático, caixa, comissões e fidelidade num só lugar.
              </p>
              <div className="flex flex-wrap gap-4">
                <Button
                  asChild
                  size="lg"
                  className="bg-gold text-gold-foreground hover:bg-gold/90 font-bold uppercase tracking-widest h-14 px-8 shadow-xl shadow-gold/20 active:scale-95 transition-all"
                >
                  <Link to="/planos" preload="intent">
                    Testar {TRIAL_LABEL} grátis
                  </Link>
                </Button>
              </div>
            </div>

            {/* Form */}
            <div className="hidden md:flex flex-col items-center justify-center relative">
              <Card className="bg-surface/80 backdrop-blur-2xl border-border p-10 rounded-[2rem] w-full max-w-[420px] shadow-2xl relative overflow-hidden">
                <div className="absolute inset-0 bg-noise opacity-[0.03] pointer-events-none" />
                <div className="relative z-10">
                  <div className="text-center mb-8">
                    <Badge className="bg-gold/10 text-gold-ink mb-2 border-gold/20">
                      COMECE AGORA
                    </Badge>
                    <h3 className="text-2xl font-black leading-tight">Transforme sua gestão</h3>
                  </div>
                  <SignupFormStepper onSubmit={onSignup} submitting={submitting} />
                </div>
              </Card>
            </div>
          </div>
        </section>

        {/* Stats Section - Gold Surface Hardening */}
        <section className="bg-gold py-20 relative overflow-hidden">
          <div className="absolute inset-0 bg-noise opacity-10 pointer-events-none" />
          <div className="container mx-auto px-4 grid grid-cols-2 md:grid-cols-4 gap-12 relative z-10">
            {[
              { value: "+10k", label: "Agendamentos/mês", icon: CalendarCheck2 },
              { value: "4.9/5", label: "Satisfação", icon: Star },
              { value: "-72%", label: "Redução de No-show", icon: TrendingUp },
              { value: "24/7", label: "IA Sofia ativa", icon: Sparkles },
            ].map((stat, i) => {
              const Icon = stat.icon;
              return (
                <div key={i} className="text-center group">
                  <Icon className="h-6 w-6 text-[#0B1220] mx-auto mb-4 group-hover:scale-110 transition-transform" />
                  <div className="text-4xl font-black text-[#0B1220] mb-1">{stat.value}</div>
                  <div className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#0B1220]">
                    {stat.label}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* ROI */}
        <section className="py-32 bg-background">
          <div className="container mx-auto px-4">
            <div className="max-w-5xl mx-auto bg-surface rounded-[32px] p-8 md:p-16 border border-border">
              <div className="grid lg:grid-cols-2 gap-16 items-center">
                <div>
                  <h2 className="text-4xl font-black mb-6">Quanto está perdendo?</h2>
                  <div className="space-y-10">
                    <ROISlider
                      label="Clientes perdidos/semana"
                      min={0}
                      max={50}
                      step={1}
                      value={missingClients}
                      onChange={setMissingClients}
                      unit=""
                    />
                    <ROISlider
                      label="Ticket médio"
                      min={20}
                      max={200}
                      step={5}
                      value={ticketAverage}
                      onChange={setTicketAverage}
                      unit="R$"
                    />
                  </div>
                </div>
                <div className="bg-primary p-10 rounded-[2rem] text-center">
                  {/* `--gold-ink` e o ouro de TEXTO SOBRE O FUNDO DO TEMA
                      (styles.css: 5.89:1 no claro, 10.35:1 no escuro sobre
                      navy). Aqui o fundo e `bg-primary`, uma superficie
                      dourada — o contrato do token nao vale, e o resultado
                      medido em pixel foi 1.10:1: texto praticamente invisivel.
                      `--gold-foreground` da 8.39:1 e ja e o par usado no botao
                      logo abaixo. */}
                  <div className="text-sm font-bold uppercase text-gold-foreground mb-4">
                    Recuperação Estimada
                  </div>
                  <div className="text-6xl font-black text-primary-foreground mb-6">
                    R$ {estimatedRecovery.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}
                  </div>
                  <p className="text-primary-foreground/70 mb-8">Por mês, com automação.</p>
                  <Button
                    asChild
                    className="w-full bg-gold text-gold-foreground font-black uppercase tracking-widest hover:bg-gold/90 shadow-lg transition-all active:scale-95"
                  >
                    <Link to="/planos">Quero recuperar</Link>
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Bento Grid: Feito por quem entende */}
        <section className="py-32 bg-surface/30">
          <div className="container mx-auto px-4">
            <div className="text-center mb-16">
              <Badge className="bg-gold/10 text-gold-ink mb-4 uppercase tracking-[0.2em] text-[10px] font-black border-gold/20">
                Experiência Real
              </Badge>
              <h2 className="text-4xl md:text-5xl font-black uppercase tracking-tighter">
                Feito por quem entende de <span className="text-gold-ink">barbearia</span>
              </h2>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 max-w-6xl mx-auto">
              <div className="col-span-2 row-span-2 relative rounded-3xl overflow-hidden group border border-border">
                <ResponsiveImage
                  src={MARKETING_IMAGES.BARBER_CUTTING}
                  alt="Corte de cabelo profissional"
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-700"
                  width={800}
                  height={800}
                />
                <div className="absolute inset-0 bg-gradient-to-t from-primary/80 to-transparent opacity-60" />
              </div>
              <div className="relative rounded-3xl overflow-hidden group border border-border h-48 md:h-full">
                <ResponsiveImage
                  src={MARKETING_IMAGES.CHAIR_CLOSEUP}
                  alt="Cadeira de barbeiro premium"
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-700"
                  width={400}
                  height={400}
                />
                <div className="absolute inset-0 bg-gradient-to-t from-primary/80 to-transparent opacity-60" />
              </div>
              <div className="relative rounded-3xl overflow-hidden group border border-border h-48 md:h-full">
                <ResponsiveImage
                  src={MARKETING_IMAGES.RAZOR_SHAVE}
                  alt="Equipamentos e ambiente de barbearia profissional"
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-700"
                  width={400}
                  height={400}
                />
                <div className="absolute inset-0 bg-gradient-to-t from-primary/80 to-transparent opacity-60" />
                {/* Gallery visually approved. Do not change assets without explicit regression test. */}
              </div>
              <div className="col-span-2 relative rounded-3xl overflow-hidden group border border-border h-64 md:h-80">
                <ResponsiveImage
                  src={MARKETING_IMAGES.INTERIOR_DARK}
                  alt="Interior da barbearia"
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-700"
                  width={800}
                  height={400}
                />
                <div className="absolute inset-0 bg-gradient-to-t from-primary/80 to-transparent opacity-60" />
              </div>
            </div>
          </div>
        </section>

        {/* Produto por dentro */}
        <section className="py-32 bg-background relative overflow-hidden">
          <div className="container mx-auto px-4">
            <div className="max-w-6xl mx-auto">
              <div className="text-center mb-16">
                <Badge className="bg-gold/10 text-gold-ink mb-4 uppercase tracking-[0.2em] text-[10px] font-black border-gold/20 italic">
                  Interface Premium
                </Badge>
                <h2 className="text-4xl md:text-5xl font-black uppercase tracking-tighter">
                  Veja por <span className="text-gold-ink">dentro</span>
                </h2>
              </div>

              <DeferredSection minHeight={520}>
                <Suspense fallback={<PreviewSkeleton />}>
                  <ProductPreviewTabs />
                </Suspense>
              </DeferredSection>
            </div>
          </div>
        </section>

        <AppPromoSection
          logo={<DZ23BarberLogo size={56} />}
          screenshot="/screenshots/barber-hoje-mobile.webp"
          className="border-y border-border bg-surface/40 text-foreground"
        />
        <DZ23VerticalCrossSell config={BARBER_TO_BEAUTY} />
      </main>

      {/* Fora do <main>: dentro dele o <footer> perde o papel `contentinfo`

            na arvore de acessibilidade. Medido: contentinfo=0 na home,

            contra 1 em /agendar e /blog. */}

      <PublicFooter />
    </div>
  );
}

/** Placeholder com a mesma altura do bloco real: evita layout shift (CLS). */
function PreviewSkeleton() {
  return (
    <div
      className="w-full rounded-2xl border border-border bg-card/50 animate-pulse"
      style={{ minHeight: 520 }}
    />
  );
}

/**
 * Só monta os filhos quando a seção se aproxima da viewport.
 * Mantém o HTML inicial leve e evita baixar/hidratar o painel demo
 * para quem nunca rola até ele.
 */
function DeferredSection({
  children,
  minHeight,
}: {
  children: React.ReactNode;
  minHeight: number;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node || visible) return;

    // Navegadores sem IntersectionObserver recebem o conteúdo imediatamente.
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "400px 0px" },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);

  return (
    <div ref={ref} style={{ minHeight: visible ? undefined : minHeight }}>
      {visible ? children : null}
    </div>
  );
}
