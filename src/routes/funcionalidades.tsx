import { createFileRoute, Link } from "@tanstack/react-router";
import { seoMeta } from "@/lib/seo";
import {
  CalendarCheck2,
  MessageCircle,
  Wallet,
  Sparkles,
  Smartphone,
  Users,
  BarChart3,
  Gift,
  Zap,
  CreditCard,
  Bell,
  TrendingUp,
  Inbox,
  Repeat,
  Megaphone,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { cn } from "@/lib/utils";
import { REAL_FEATURES, type FeatureMetadata } from "@/lib/features-inventory";

export const Route = createFileRoute("/funcionalidades")({
  head: () =>
    seoMeta({
      title: "Funcionalidades DZ23 Barber | Vitrine Real do Sistema",
      description:
        "Explore as funcionalidades reais da DZ23 Barber: Agenda inteligente, WhatsApp Integrado, IA Sofia, Financeiro e CRM.",
      path: "/funcionalidades",
    }),
  component: FeaturesPage,
});

const CORE_FEATURES = REAL_FEATURES.filter((f) => f.category === "CORE");
const MANAGEMENT_FEATURES = REAL_FEATURES.filter((f) => f.category === "MANAGEMENT");
const GROWTH_FEATURES = REAL_FEATURES.filter((f) => f.category === "GROWTH");
const EXPERIENCE_FEATURES = REAL_FEATURES.filter((f) => f.category === "EXPERIENCE");

function FeaturesPage() {
  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col pt-20 transition-colors duration-300">
      <PublicHeader />
      <main className="flex-1">
        {/* Hero Section */}
        <section className="relative py-24 md:py-32 overflow-hidden bg-primary text-primary-foreground">
          <div className="absolute inset-0 opacity-10 bg-[url('/textures/cubes.png')]" />
          <div className="container mx-auto px-4 relative z-10 text-center">
            <Badge className="bg-gold text-gold-foreground mb-6 uppercase tracking-[0.2em] text-[10px] font-black border-none py-1.5 px-4">
              ECOSSISTEMA COMPLETO
            </Badge>
            <h1 className="text-5xl md:text-7xl font-black tracking-tighter mb-8 leading-none max-w-4xl mx-auto text-primary-foreground">
              Vitrine Real <br />
              <span className="text-gold-ink italic">DZ23 Barber.</span>
            </h1>
            <p className="text-xl text-primary-foreground/80 max-w-2xl mx-auto leading-relaxed">
              O que você vê aqui é o que realmente existe no sistema. Sem cards genéricos, apenas
              software real para barbearias premium.
            </p>
          </div>
        </section>

        {/* Core Features */}
        <section className="py-24">
          <div className="container mx-auto px-4">
            <div className="text-center mb-16">
              <Badge className="bg-gold/10 text-gold-ink mb-4 uppercase tracking-[0.2em] text-[10px] font-black border-gold/20 italic">
                Recursos Principais
              </Badge>
              <h2 className="text-3xl md:text-4xl font-black uppercase tracking-tighter">
                O coração do seu <span className="text-gold-ink">negócio</span>
              </h2>
            </div>

            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 max-w-7xl mx-auto mb-24">
              {CORE_FEATURES.map((f, i) => (
                <FeatureCard key={f.id} feature={f} index={i} />
              ))}
            </div>

            {/* Management */}
            <div className="text-center mb-16">
              <Badge className="bg-gold/10 text-gold-ink mb-4 uppercase tracking-[0.2em] text-[10px] font-black border-gold/20 italic">
                Gestão da Barbearia
              </Badge>
              <h2 className="text-3xl md:text-4xl font-black uppercase tracking-tighter">
                Controle <span className="text-gold-ink">Absoluto</span>
              </h2>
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
                  <Badge className="bg-gold/10 text-gold-ink mb-2 uppercase tracking-[0.2em] text-[10px] font-black border-gold/20 italic">
                    Crescimento
                  </Badge>
                  <h3 className="text-2xl font-black uppercase tracking-tighter">
                    Fidelize e <span className="text-gold-ink">Escalone</span>
                  </h3>
                </div>
                <div className="space-y-4">
                  {GROWTH_FEATURES.map((f, i) => (
                    <FeatureCard key={f.id} feature={f} small index={i} />
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-8">
                  <Badge className="bg-gold/10 text-gold-ink mb-2 uppercase tracking-[0.2em] text-[10px] font-black border-gold/20 italic">
                    Experiência Digital
                  </Badge>
                  <h3 className="text-2xl font-black uppercase tracking-tighter">
                    Para o seu <span className="text-gold-ink">Cliente</span>
                  </h3>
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
            <h2 className="text-4xl md:text-5xl font-black tracking-tighter mb-8 text-primary-foreground">
              Pronto para elevar o nível?
            </h2>
            <div className="flex flex-wrap gap-4 justify-center">
              <Button
                asChild
                size="lg"
                className="bg-gold text-gold-foreground hover:bg-gold/90 font-black uppercase tracking-widest px-8 shadow-[0_0_20px_rgba(201,162,39,0.3)] transition-all active:scale-95"
              >
                <Link to="/planos">Ver planos</Link>
              </Button>
              <Button
                asChild
                size="lg"
                className="bg-white text-[#0B1020] hover:bg-[#F1F1F1] font-black uppercase tracking-widest px-8 shadow-xl border border-white/15 transition-all active:scale-95"
              >
                <Link to="/contato">Falar com consultor</Link>
              </Button>
            </div>
          </div>
        </section>
      </main>
      <PublicFooter />
    </div>
  );
}

import { motion } from "framer-motion";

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
      <motion.div
        initial={{ opacity: 0, x: -20 }}
        whileInView={{ opacity: 1, x: 0 }}
        viewport={{ once: true }}
        transition={{ delay: index * 0.1 }}
      >
        <Card className="p-6 border-border bg-surface/30 hover:bg-surface/50 hover:border-gold/20 transition-all duration-300 group flex items-start gap-4 cursor-default">
          <div className="h-10 w-10 shrink-0 flex items-center justify-center rounded-xl bg-gold/10 text-gold-ink group-hover:scale-110 transition-transform">
            <Icon className="h-5 w-5" />
          </div>
          <div>
            <h4 className="text-base font-black uppercase tracking-tighter mb-1 group-hover:text-gold-ink transition-colors">
              {f.title}
            </h4>
            <p className="text-xs text-muted-foreground leading-relaxed">{f.description}</p>
          </div>
        </Card>
      </motion.div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true }}
      transition={{ delay: index * 0.1 }}
    >
      <Card className="p-8 border-border bg-surface/50 hover:border-gold/30 transition-all duration-300 group overflow-hidden cursor-default h-full">
        <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-gold/10 text-gold-ink mb-6 group-hover:rotate-12 transition-transform">
          <Icon className="h-6 w-6" />
        </div>

        <div className="aspect-video relative rounded-xl overflow-hidden mb-6 bg-muted border border-border flex items-center justify-center p-4">
          <div className="w-full h-full relative bg-card rounded-lg border border-border overflow-hidden shadow-sm">
            {f.id === "agenda" && (
              <div className="p-4 space-y-2">
                <div className="h-2 w-1/3 bg-gold/50 rounded" />
                <div className="grid grid-cols-7 gap-1">
                  {Array.from({ length: 14 }).map((_, i) => (
                    <div
                      key={i}
                      className={cn("h-4 rounded shadow-sm", i === 3 ? "bg-gold" : "bg-muted")}
                    />
                  ))}
                </div>
                <div className="space-y-1 mt-2">
                  <div className="h-7 w-full bg-gold/10 dark:bg-gold/30 rounded flex items-center px-2 text-[9px] text-foreground font-bold border border-gold/40">
                    09:00 João - Corte
                  </div>
                  <div className="h-7 w-full bg-gold/10 dark:bg-gold/30 rounded flex items-center px-2 text-[9px] text-foreground font-bold border border-gold/40">
                    10:00 Pedro - Barba
                  </div>
                  <div className="h-7 w-full bg-gold/10 dark:bg-gold/30 rounded flex items-center px-2 text-[9px] text-foreground font-bold border border-gold/40">
                    11:30 Carlos - Corte + Barba
                  </div>
                </div>
              </div>
            )}
            {f.id === "whatsapp" && (
              <div className="p-4 space-y-3">
                <div className="flex justify-start">
                  <div className="bg-muted text-foreground text-[9px] p-2 rounded-r-lg rounded-t-lg max-w-[85%] border border-border shadow-sm font-bold">
                    WhatsApp Unificado
                  </div>
                </div>
                <div className="flex justify-end">
                  <div className="bg-gold text-gold-foreground text-[9px] p-2 rounded-l-lg rounded-t-lg max-w-[85%] font-bold shadow-sm">
                    Confirmar horário?
                  </div>
                </div>
                <div className="flex justify-start">
                  <div className="bg-muted text-foreground text-[9px] p-2 rounded-r-lg rounded-t-lg max-w-[85%] border border-border shadow-sm">
                    Sim, confirmado!
                  </div>
                </div>
              </div>
            )}
            {f.id === "sofia" && (
              <div className="p-4 flex flex-col items-center justify-center h-full space-y-3">
                <div className="w-12 h-12 rounded-full bg-gold/10 flex items-center justify-center border-2 border-gold shadow-[0_0_20px_rgba(201,162,39,0.2)]">
                  <Sparkles className="w-6 h-6 text-gold-ink animate-pulse" />
                </div>
                <div className="text-[10px] text-gold-ink font-black uppercase text-center">
                  Posso agendar com João às 14h?
                </div>
              </div>
            )}
            {f.id === "atendimento" && (
              <div className="p-4 space-y-2">
                <div className="text-[9px] text-muted-foreground font-bold uppercase mb-2">
                  Inbox Unificado
                </div>
                <div className="flex items-center gap-2 bg-gold/10 dark:bg-gold/20 p-2 rounded border border-gold/30">
                  <div className="w-4 h-4 rounded-full bg-gold" />
                  <div className="text-[8px] text-foreground font-bold">João (WhatsApp)</div>
                </div>
                <div className="flex items-center gap-2 bg-muted p-2 rounded border border-border">
                  <div className="w-4 h-4 rounded-full bg-muted-foreground/30" />
                  <div className="text-[8px] text-muted-foreground">Pedro (Sofia)</div>
                </div>
              </div>
            )}
            {f.id === "crm" && (
              <div className="p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-full bg-gold/10 border border-gold/40 flex items-center justify-center text-[10px] text-foreground font-bold">
                    JS
                  </div>
                  <div className="space-y-1">
                    <div className="text-[10px] text-foreground font-bold">João Silva</div>
                    <div className="text-[8px] text-gold-ink font-bold">Retorno: 27 dias</div>
                  </div>
                </div>
                <div className="h-10 w-full bg-muted border border-border rounded-lg p-2">
                  <div className="h-1 w-full bg-gold/20 rounded-full">
                    <div className="h-full w-3/4 bg-gold rounded-full" />
                  </div>
                  <div className="text-[7px] text-muted-foreground mt-2 uppercase">
                    Ticket Médio: R$ 85,00
                  </div>
                </div>
              </div>
            )}
            {f.id === "caixa" && (
              <div className="p-4 space-y-4">
                <div className="flex justify-between items-end">
                  <div className="space-y-1">
                    <div className="text-[9px] text-muted-foreground font-bold uppercase">
                      Receita Hoje
                    </div>
                    <div className="text-lg text-foreground font-black">R$ 1.240</div>
                  </div>
                  <div className="h-8 w-8 bg-gold rounded-lg flex items-center justify-center shadow-lg">
                    <Wallet className="w-4 h-4 text-gold-foreground" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="h-6 bg-emerald-500/10 rounded border border-emerald-500/20 text-[8px] text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold">
                    Entradas
                  </div>
                  <div className="h-6 bg-rose-500/10 rounded border border-rose-500/20 text-[8px] text-rose-600 dark:text-rose-400 flex items-center justify-center font-bold">
                    Saídas
                  </div>
                </div>
              </div>
            )}
            {/* Default fallback for other implemented features */}
            {!["agenda", "whatsapp", "sofia", "atendimento", "crm", "caixa"].includes(f.id) && (
              <div className="p-4 flex flex-col items-center justify-center h-full">
                <Icon className="w-8 h-8 text-gold/30 mb-2" />
                <div className="text-[9px] text-muted-foreground font-bold uppercase tracking-widest text-center">
                  {f.title}
                </div>
              </div>
            )}
          </div>
        </div>

        <h3 className="text-xl font-black uppercase tracking-tighter mb-3 group-hover:text-gold-ink transition-colors">
          {f.title}
        </h3>
        <p className="text-sm text-muted-foreground leading-relaxed">{f.description}</p>
      </Card>
    </motion.div>
  );
}
