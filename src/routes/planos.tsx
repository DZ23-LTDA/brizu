import { AvisoPlanosNoApp } from "@/components/app-nativo/aviso-planos-no-app";
import { createFileRoute, Link } from "@tanstack/react-router";
import { TRIAL_LABEL } from "@/lib/financeiro/billing/trial";
import { jsonLdSeguro, seoMeta } from "@/lib/conteudo/seo";
import {
  organizationJsonLd,
  PUBLIC_BRANDS,
  softwareApplicationJsonLd,
} from "@/lib/conteudo/discoverability";
import { MARCA } from "@/lib/infra/marca";
import { useState, useMemo } from "react";
import { Check, X, ArrowRight, CreditCard, Gift, LogOut, Unlock } from "lucide-react";
import { m, AnimatePresence } from "framer-motion";
import { MovimentoSobDemanda } from "@/components/motion/movimento-sob-demanda";
import { COMPARACAO_DE_PLANOS, PLANS, planPeriodPrice } from "@/data/planos";
import { cicloDoCatalogo, mesesDoCiclo, type CicloVendido } from "@/lib/financeiro/billing/catalog";
import {
  displayDiscountPercent,
  STRIPE_CATALOG,
  type BillingCycle as CatalogCycle,
} from "@/data/stripe-catalog";
import { Button } from "@/components/ui/button";
import { BotaoTestarGratis } from "@/components/public/botao-testar-gratis";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { MARKETING_IMAGES } from "@/data/marketing-assets";
import { cn } from "@/lib/utils";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { ROISlider } from "@/components/roi-calculator";
import { WhatsappHumano } from "@/components/public/whatsapp-humano";

const reais = (centavos: number) =>
  (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export const Route = createFileRoute("/planos")({
  component: PaginaDePlanos,
  head: () => ({
    ...seoMeta({
      title: "Planos e preços do Brizu — agenda online para salões, estética e bem-estar",
      description: `Planos de ${reais(STRIPE_CATALOG.starter.prices.monthly.amountCents)} a ${reais(STRIPE_CATALOG.enterprise.prices.monthly.amountCents)} por mês, de 1 a 15+ profissionais. ${TRIAL_LABEL} grátis, sem cartão. Sinal via Pix contra falta, agenda online, lembretes no WhatsApp, caixa e pagamentos.`,
      path: "/planos",
      image: "/marketing/brizu/planos-hero.webp",
    }),
    scripts: [
      {
        type: "application/ld+json",
        children: jsonLdSeguro(softwareApplicationJsonLd(PUBLIC_BRANDS.barber)),
      },
      {
        type: "application/ld+json",
        children: jsonLdSeguro(organizationJsonLd(PUBLIC_BRANDS.barber)),
      },
      {
        type: "application/ld+json",
        children: jsonLdSeguro({
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Brizu", item: `${MARCA.origem}/` },
            {
              "@type": "ListItem",
              position: 2,
              name: "Planos e preços",
              item: `${MARCA.origem}/planos`,
            },
          ],
        }),
      },
    ],
  }),
});

type BillingCycle = CicloVendido;

/** A página com os recursos de animação sob demanda (dimensão 5, F5c). */
function PaginaDePlanos() {
  return (
    <MovimentoSobDemanda>
      <PlansPage />
    </MovimentoSobDemanda>
  );
}

function PlansPage() {
  const [cycle, setCycle] = useState<BillingCycle>("yearly");
  const [missingClients, setMissingClients] = useState(15);
  const [ticketAverage, setTicketAverage] = useState(50);

  // G3: só a conta do que a falta custa (4 semanas no mês), sem fator de
  // "recuperação" inventado
  const custoMensalDasFaltas = useMemo(
    () => missingClients * ticketAverage * 4,
    [missingClients, ticketAverage],
  );
  // quantos atendimentos que deixam de faltar pagam o plano de 2 a 5
  // profissionais no mês (preço do catálogo, não número fixo no texto)
  const precoMensalPro = STRIPE_CATALOG.pro.prices.monthly.amountCents / 100;
  const clientesQuePagamOPlano =
    precoMensalPro > 0 && ticketAverage > 0 ? Math.ceil(precoMensalPro / ticketAverage) : null;

  return (
    <div className="min-h-screen bg-background text-foreground font-sans selection:bg-gold selection:text-gold-foreground pt-20">
      <PublicHeader />
      {/* no app nativo os planos não são vendidos (src/lib/infra/app-nativo.ts) */}
      <AvisoPlanosNoApp className="mx-auto mt-12 max-w-lg" />
      <main id="main-content" className="so-web">
        {/* Hero */}
        <section
          data-conferido="planos-hero"
          className="relative pt-12 md:pt-16 pb-10 overflow-hidden"
        >
          <div className="absolute inset-0 z-0">
            {/* Fundo decorativo (blur, cinza, 20% de opacidade) e LCP do /planos.
                Escolha deliberada por tela (G6 item 9): no celular vai a de 320 px
                (8 KB): borrada assim, não se distingue da maior, e um celular com
                DPR 3 deixa de baixar a original (~200 KB). Em telas largas, 960 ou a
                original (também a og:image). O e2e contraste-foto confere a escolha. */}
            <picture>
              <source media="(max-width: 767px)" srcSet={MARKETING_IMAGES.HERO_BG_320} />
              <img
                src={MARKETING_IMAGES.HERO_BG}
                srcSet={`${MARKETING_IMAGES.HERO_BG_960} 960w, ${MARKETING_IMAGES.HERO_BG} 2752w`}
                sizes="100vw"
                alt=""
                width={1920}
                height={1080}
                loading="eager"
                decoding="async"
                fetchPriority="high"
                className="w-full h-full object-cover opacity-20 blur-[2px] grayscale"
              />
            </picture>
            <div className="absolute inset-0 bg-gradient-to-b from-background via-background/80 to-background" />
          </div>

          <div className="container relative z-10 mx-auto px-4 text-center">
            {/* O título (h1) desta seção já foi o LCP de /planos (hoje a medição das capturas aponta a
                imagem de fundo acima). Ele nascia dentro de <m.div initial={{opacity:0, y:20}}>,
                então o SSR entregava o título invisível e ele só pintava na hidratação.
                Medido com Slow 4G + CPU 4x, 3 rodadas, cache frio:
                  /planos 4568 ms (meta 2500) -> FORA
                  /        2308 ms (já com CSS) · /funcionalidades 1852 ms
                Agora a entrada é CSS: o título pinta com o HTML. */}
            <div className="animate-hero-in">
              {/* As quebras do título são todas explícitas desde sm (640 px): nenhuma linha fica
                  para o text-wrap: balance das páginas públicas decidir. Com a quebra deixada a
                  ele, a troca da reserva pela Sora mudava a linha: a 768 px, "O retorno de uma
                  agenda cheia." media 739,8 px na Sora e 734,5 na reserva Arial numa coluna de
                  736 (3 linhas numa, 2 na outra, a página descia 50 px); de 640 a 767, o balance
                  quebrava "O preço de / um atendimento." na reserva e "O preço de um /
                  atendimento." na Sora. Com cada linha fixa, basta ela caber com folga nas duas
                  fontes (medido no Chromium, Sora 700 contra Arial Bold, -0.03em; a coluna é a
                  da tela menos o px-4, até max-w-4xl):
                  - sm (640 a 767, 48 px): "O preço de um / atendimento. / O retorno de uma /
                    agenda cheia."; a mais longa ocupa no máximo 67% da coluna;
                  - md e lg: "O preço de um atendimento. / O retorno de uma / agenda cheia."; a
                    mais longa ocupa no máximo 91% da coluna (768 px) e 93% (1024 px, 60 px).
                  Abaixo de 640 px o título corre solto, como os outros. O e2e fontes-reserva
                  confere as linhas e a folga. */}
              <h1 className="titulo-hero mx-auto mb-6 max-w-4xl">
                {/* multi-ramo: nada de "corte" (decisão do orquestrador, 2026-12-09). Uma cor só:
                    a palavra colorida no título fica para o hero da home. */}
                O preço de um <br className="hidden sm:block md:hidden" />
                atendimento. <br className="hidden sm:block" />O retorno de uma{" "}
                <br className="hidden sm:block" />
                agenda cheia.
              </h1>
              {/* sem os três selos que ficavam aqui: repetiam esta frase e a faixa de garantias
                  mais abaixo */}
              <p className="mx-auto max-w-2xl text-lg leading-relaxed text-muted-foreground sm:text-xl">
                {TRIAL_LABEL} grátis, sem cartão de crédito. <br className="md:hidden" />
                Sem fidelidade: cancele pelo painel quando quiser.
              </p>
            </div>
          </div>
        </section>

        {/* Cycle Toggle */}
        <section className="pt-4 pb-20">
          <div className="container mx-auto px-4">
            <div className="flex flex-col items-center">
              <div
                className="relative flex w-full max-w-[24.5rem] p-1 bg-surface rounded-2xl border border-border mb-4 sm:inline-flex sm:w-auto sm:max-w-none"
                role="group"
                aria-label="Ciclo de faturamento"
              >
                <div className="absolute inset-0 z-0 pointer-events-none">
                  <m.div
                    className="bg-gold rounded-xl h-full"
                    animate={{
                      x: cycle === "monthly" ? "0%" : cycle === "sixMonth" ? "100%" : "200%",
                      width: "33.333%",
                    }}
                    transition={{ type: "spring", bounce: 0.2, duration: 0.6 }}
                  />
                </div>

                <button
                  type="button"
                  aria-pressed={cycle === "monthly"}
                  onClick={() => setCycle("monthly")}
                  className={cn(
                    "relative z-10 min-w-0 flex-1 px-2 sm:flex-none sm:px-6 py-3 rounded-xl text-xs font-bold transition-colors duration-200 sm:w-32 any-pointer-coarse:min-h-11",
                    cycle === "monthly"
                      ? "text-gold-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Mensal
                </button>
                <button
                  type="button"
                  aria-pressed={cycle === "sixMonth"}
                  onClick={() => setCycle("sixMonth")}
                  className={cn(
                    "relative z-10 min-w-0 flex-1 px-2 sm:flex-none sm:px-6 py-3 rounded-xl text-xs font-bold transition-colors duration-200 sm:w-32 flex flex-col items-center justify-center any-pointer-coarse:min-h-11",
                    cycle === "sixMonth"
                      ? "text-gold-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>Semestral</span>
                  <span
                    className={cn(
                      "text-xs font-bold",
                      cycle === "sixMonth" ? "text-gold-foreground/80" : "text-gold-ink",
                    )}
                  >
                    -15%
                  </span>
                </button>
                <button
                  type="button"
                  aria-pressed={cycle === "yearly"}
                  onClick={() => setCycle("yearly")}
                  className={cn(
                    "relative z-10 min-w-0 flex-1 px-2 sm:flex-none sm:px-6 py-3 rounded-xl text-xs font-bold transition-colors duration-200 sm:w-32 flex flex-col items-center justify-center any-pointer-coarse:min-h-11",
                    cycle === "yearly"
                      ? "text-gold-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>Anual</span>
                  <span
                    className={cn(
                      "text-xs font-bold",
                      cycle === "yearly" ? "text-gold-foreground/80" : "text-gold-ink",
                    )}
                  >
                    -30%
                  </span>
                </button>
              </div>

              <m.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="text-gold-ink text-xs font-bold flex items-center gap-2 mb-12"
              >
                <ArrowRight className="w-3 h-3 rotate-90" /> Mais econômico
              </m.div>

              {/* Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 w-full max-w-7xl mx-auto">
                {PLANS.map((plan, idx) => (
                  <PricingCard key={plan.id} plan={plan} cycle={cycle} index={idx} />
                ))}
              </div>
              {/* G6, item 5: dúvida na hora de escolher o plano vai para uma pessoa */}
              <div className="mt-10 flex flex-col items-center gap-2 text-center">
                <p className="text-sm text-muted-foreground">
                  Ficou em dúvida sobre qual plano escolher?
                </p>
                <WhatsappHumano pagina="planos" />
              </div>
            </div>
          </div>
        </section>

        {/* Comparison Table Section */}
        <section className="py-24 bg-surface/30">
          <div className="container mx-auto px-4 max-w-6xl">
            <div className="text-center mb-16">
              <h2 className="titulo-secao revela-titulo mb-4">Compare os planos</h2>
              <p className="mx-auto max-w-2xl text-muted-foreground">
                Todos os planos pagos têm as mesmas funções. Muda só quantos profissionais cabem na
                agenda.
              </p>
            </div>

            {/* rolagem lateral no celular: focável para quem usa teclado (WCAG 2.1.1) */}
            <div
              className="overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-ink"
              tabIndex={0}
              role="region"
              aria-label="Comparação dos planos"
            >
              <table className="w-full min-w-[560px] border-collapse">
                <thead>
                  <tr className="border-b border-border">
                    <th className="py-6 px-4 text-left text-xs font-bold text-muted-foreground w-1/3">
                      Recursos
                    </th>
                    {PLANS.map((p) => (
                      <th
                        key={p.id}
                        className="py-6 px-4 text-center text-xs font-bold text-foreground"
                      >
                        {p.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {COMPARACAO_DE_PLANOS.map((row, i) => (
                    <tr key={i} className="hover:bg-foreground/5 transition-colors">
                      <td className="py-4 px-4 text-sm font-bold text-muted-foreground">
                        {row.label}
                      </td>
                      {row.values.map((v, j) => (
                        <td key={j} className="py-4 px-4 text-center">
                          {typeof v === "boolean" ? (
                            v ? (
                              <Check className="w-4 h-4 text-gold-ink mx-auto" />
                            ) : (
                              <X className="w-4 h-4 text-muted-foreground/20 mx-auto" />
                            )
                          ) : (
                            <span className="text-xs font-bold">{v}</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        {/* ROI Calculator */}
        <section className="py-24 bg-background text-foreground">
          <div className="container mx-auto px-4">
            <div className="max-w-5xl mx-auto bg-surface rounded-[32px] p-8 md:p-16 border border-border shadow-xl">
              <div className="grid lg:grid-cols-2 gap-16 items-center">
                <div>
                  <h2 className="titulo-secao revela-titulo mb-6">
                    Quanto a falta sem aviso <br className="hidden md:block" />
                    custa para você?
                  </h2>
                  <p className="text-lg text-muted-foreground mb-10 font-medium">
                    Cada cliente que não aparece é um horário vago que ninguém mais usa. Ajuste os
                    controles e veja quanto isso pesa no mês.
                  </p>

                  <div className="space-y-10">
                    <ROISlider
                      label="Clientes que faltam por semana"
                      min={0}
                      max={50}
                      step={1}
                      value={missingClients}
                      onChange={setMissingClients}
                      unit=""
                    />
                    <ROISlider
                      label="Ticket médio por cliente"
                      min={20}
                      max={200}
                      step={5}
                      value={ticketAverage}
                      onChange={setTicketAverage}
                      unit="R$"
                    />
                  </div>
                </div>

                <div className="bg-primary rounded-[24px] p-10 text-primary-foreground flex flex-col justify-center text-center lg:text-left relative overflow-hidden">
                  <div className="absolute top-0 right-0 w-32 h-32 bg-gold/10 blur-[60px] rounded-full" />
                  <span className="text-primary-foreground/80 text-xs font-bold mb-4">
                    O que as faltas custam por mês
                  </span>
                  <div className="text-6xl md:text-7xl font-bold text-primary-foreground mb-6 tracking-tight tabular-nums">
                    R$ {custoMensalDasFaltas.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}
                  </div>
                  <p className="text-primary-foreground/80 text-sm font-medium mb-8">
                    O sinal via Pix e o lembrete no WhatsApp, em que o cliente confirma respondendo
                    1, atacam esse prejuízo: quem marca e não aparece não leva o seu horário de
                    graça.
                  </p>

                  <div className="pt-8 border-t border-primary-foreground/10">
                    {clientesQuePagamOPlano !== null && (
                      <p className="text-primary-foreground/80 font-bold mb-6">
                        O plano de {STRIPE_CATALOG.pro.label.toLowerCase()} (
                        {reais(STRIPE_CATALOG.pro.prices.monthly.amountCents)} por mês) se paga com{" "}
                        <span className="text-primary-foreground font-bold underline decoration-2 underline-offset-4">
                          {clientesQuePagamOPlano}{" "}
                          {clientesQuePagamOPlano === 1 ? "cliente" : "clientes"}
                        </span>{" "}
                        que deixam de faltar no mês.
                      </p>
                    )}
                    <BotaoTestarGratis formato="largo" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Guarantee Strip */}
        <section className="bg-surface border-y border-border py-12">
          <div className="container mx-auto px-4">
            <div className="rotulo grid grid-cols-2 lg:grid-cols-4 gap-8 text-center text-muted-foreground">
              <div className="flex flex-col items-center gap-3">
                <Gift className="w-6 h-6 text-gold-ink" aria-hidden="true" />
                <span>{TRIAL_LABEL} grátis, sem cartão</span>
              </div>
              <div className="flex flex-col items-center gap-3">
                <CreditCard className="w-6 h-6 text-gold-ink" aria-hidden="true" />
                <span>Cartão ou Pix pela Stripe</span>
              </div>
              <div className="flex flex-col items-center gap-3">
                <Unlock className="w-6 h-6 text-gold-ink" aria-hidden="true" />
                <span>Sem fidelidade</span>
              </div>
              <div className="flex flex-col items-center gap-3">
                <LogOut className="w-6 h-6 text-gold-ink" aria-hidden="true" />
                <span>Cancele via painel</span>
              </div>
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section className="py-24 bg-background">
          <div className="container mx-auto px-4 max-w-3xl">
            <div className="text-center mb-16">
              <h2 className="titulo-secao revela-titulo mb-4 text-foreground">
                Tudo o que você precisa saber
              </h2>
              <p className="mx-auto max-w-2xl text-muted-foreground">
                Transparência total sobre cobrança e funcionamento.
              </p>
            </div>

            <Accordion type="single" collapsible className="space-y-4">
              {FAQ_ITEMS.map((item, idx) => (
                <AccordionItem
                  key={idx}
                  value={`item-${idx}`}
                  className="border-border bg-surface px-6 rounded-2xl"
                >
                  <AccordionTrigger className="text-left text-base font-semibold py-6 hover:no-underline hover:text-gold-ink transition-colors">
                    {item.q}
                  </AccordionTrigger>
                  <AccordionContent className="text-muted-foreground leading-relaxed pb-6 text-sm">
                    {item.a}
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          </div>
        </section>

        <PublicFooter />
      </main>
    </div>
  );
}

function PricingCard({
  plan,
  cycle,
  index,
}: {
  plan: (typeof PLANS)[0];
  cycle: BillingCycle;
  index: number;
}) {
  const isRecommended = plan.id === "pro";

  // Preço exibido = preço REAL da Stripe (catálogo canônico), nunca um cálculo
  // aproximado no cliente. Evita divergir do valor efetivamente cobrado.
  const catalogCycle: CatalogCycle = cicloDoCatalogo(cycle);

  const totalPeriod = useMemo(
    () => planPeriodPrice(plan.id, catalogCycle),
    [plan.id, catalogCycle],
  );

  const months = mesesDoCiclo(cycle);
  const currentPrice = totalPeriod / months;
  const savings = plan.monthlyPrice * months - totalPeriod;

  // Desconto REAL calculado do catálogo. Se o ciclo não for mais barato, nenhum
  // selo é exibido — não anunciamos economia que o cliente não vai receber.
  const discountPercentage = displayDiscountPercent(plan.id, catalogCycle);

  return (
    <div
      style={{ ["--hero-delay" as string]: `${index * 100}ms` }}
      className={cn(
        "animate-hero-in relative flex flex-col p-8 rounded-[32px] border border-border bg-surface transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-500",
        isRecommended && "lg:scale-105 z-10 border-gold ring-1 ring-gold/50",
      )}
    >
      {isRecommended && (
        <div className="absolute -top-4 left-1/2 -translate-x-1/2 bg-gold text-gold-foreground text-xs font-bold px-6 py-1.5 rounded-full shadow-lg">
          Recomendado para equipes
        </div>
      )}

      {discountPercentage && (
        <div className="absolute top-8 right-8 bg-gold/10 text-gold-ink text-xs font-bold px-3 py-1 rounded-lg border border-gold/20">
          {discountPercentage}% OFF
        </div>
      )}

      <div className="mb-8">
        {/* h2: os cartões vêm logo depois do h1, antes de qualquer outro h2 (era h1 → h3).
            Com selo de desconto, o nome reserva o canto para ele não ficar por cima: 92 px, o selo
            (até 84) e uma folga. Com 96, "1 Profissional" quebrava na fonte reserva e empurrava o cartão. */}
        <h2 className={cn("titulo-subsecao mb-1", discountPercentage && "pr-23")}>{plan.name}</h2>
        <p className="rotulo mb-6 text-muted-foreground">{plan.professionalRange}</p>

        <div className="flex items-baseline gap-2 mb-1">
          <span className="text-sm font-medium text-muted-foreground">R$</span>
          <AnimatePresence mode="wait">
            <m.span
              key={currentPrice}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="text-4xl font-bold tabular-nums sm:text-5xl"
            >
              {/* Preço com centavos, idêntico ao DZ23 Beleza e ao valor da Stripe.
                  Antes arredondava para R$ 90 / 130 / 190 / 260 e divergia do
                  cobrado (R$ 89,90 …) e do outro site do ecossistema. */}
              {currentPrice.toLocaleString("pt-BR", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </m.span>
          </AnimatePresence>
          <span className="text-xs font-medium text-muted-foreground">/mês</span>
        </div>

        {cycle !== "monthly" && (
          <div className="flex flex-col gap-1 mt-2">
            <span className="text-xs text-muted-foreground font-bold">
              Total do período: R${" "}
              {totalPeriod.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}
            </span>
            {/* Só afirmamos economia quando ela existe de fato no catálogo. */}
            {savings > 0 && (
              <span className="text-xs text-gold-ink font-bold">
                Você economiza R$ {savings.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="space-y-6 flex-1 mb-8">
        <Button
          asChild
          className={cn(
            "w-full h-14 rounded-2xl text-xs font-bold transition-[color,background-color,border-color,box-shadow,opacity,transform] shadow-xl",
            isRecommended
              ? "bg-gold text-gold-foreground hover:bg-gold/90 hover:scale-[1.02] shadow-gold/10"
              : "bg-background border border-border hover:bg-surface text-foreground",
          )}
        >
          {/* quem clica em "testar" é visitante novo: abre o cadastro, não a tela de entrar.
              O cadastro não recebe o plano (o teste libera tudo; o plano se escolhe depois). */}
          <Link to="/login" search={{ cadastro: true }}>
            Testar {TRIAL_LABEL} grátis
          </Link>
        </Button>

        <ul className="space-y-4 pt-6 border-t border-border">
          {plan.features.included.map((feature, i) => (
            <li
              key={i}
              className={cn(
                "flex gap-3 text-xs font-bold",
                plan.features.highlighted?.some((h) => feature.includes(h))
                  ? "text-foreground"
                  : "text-muted-foreground",
              )}
            >
              <Check className="w-4 h-4 text-gold-ink shrink-0" />
              <span>{feature}</span>
            </li>
          ))}
          {plan.features.excluded.map((feature, i) => (
            <li
              key={i}
              className="flex gap-3 text-xs font-bold text-muted-foreground line-through decoration-muted-foreground/50"
            >
              <X className="w-4 h-4 shrink-0" />
              <span>{feature}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const FAQ_ITEMS = [
  {
    q: "Dá para usar com aulas em turma, como pilates e personal?",
    a: "Não. Pilates e personal usam o Brizu para atendimento individual, com hora marcada, sem turmas nem matrículas.",
  },
  {
    q: "O Brizu é realmente grátis para testar?",
    a: `Sim. Você tem ${TRIAL_LABEL} de acesso total à plataforma, com todos os recursos liberados, sem precisar cadastrar cartão de crédito.`,
  },
  {
    q: `O que acontece após os ${TRIAL_LABEL}?`,
    a: "Sua conta fica em modo de consulta: seus dados continuam guardados e podem ser consultados. Para voltar a lançar agendamentos, clientes e caixa, escolha um dos planos.",
  },
  {
    q: "Posso trocar de plano a qualquer momento?",
    a: "Sim. Pelo painel você escolhe outro plano ou gerencia a assinatura na área de cobrança, com pagamento processado pela Stripe.",
  },
  {
    q: "Quais as formas de pagamento?",
    a: "Cartão de crédito e Pix (Pix Automático para a cobrança recorrente), processados pela Stripe.",
  },
  {
    q: "Tem taxa de cancelamento ou fidelidade?",
    a: "Não. O Brizu é uma plataforma por assinatura recorrente. Você pode cancelar quando quiser sem multas ou taxas escondidas.",
  },
  {
    q: "Uso outro sistema. Consigo trazer meus clientes?",
    a: "Você traz a lista de clientes do Excel ou em CSV pelo painel e vê o que vai entrar antes de confirmar. Quem já está cadastrado não muda. Dá para desfazer a importação em até 30 dias: saem os clientes que ainda não foram usados nem alterados. Serviços e profissionais você cadastra no painel; o histórico de atendimentos do sistema antigo não é importado.",
  },
];
