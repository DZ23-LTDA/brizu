/**
 * Planos comerciais do DZ23 (conteúdo) + preços vindos do catálogo canônico da Stripe.
 *
 * PREÇO NÃO É DEFINIDO AQUI. `monthlyPrice`, `yearlyDiscount` e `sixMonthDiscount`
 * são derivados de `@/data/stripe-catalog`, que é a fonte única compartilhada entre
 * DZ23 Barber e DZ23 Beleza (mesmos `price_id` da Stripe nos dois sites).
 */
import {
  STRIPE_CATALOG,
  cycleDiscount,
  priceFor,
  type BillingCycle,
  type PlanTier,
} from "@/data/stripe-catalog";

export interface PlanDef {
  id: PlanTier;
  name: string;
  professionalRange: string;
  description: string;
  monthlyPrice: number;
  yearlyDiscount: number;
  sixMonthDiscount: number;
  features: {
    included: string[];
    excluded: string[];
    highlighted?: string[];
  };
}

/** Preço exato do período, em reais, exatamente como cobrado pela Stripe. */
export function planPeriodPrice(tier: PlanTier, cycle: BillingCycle): number {
  return priceFor(tier, cycle).amountCents / 100;
}

export const PLANS: PlanDef[] = [
  {
    id: "starter",
    name: "1 Profissional",
    professionalRange: "Pra quem tá começando sozinho",
    description: "Gestão essencial para o profissional autônomo.",
    monthlyPrice: STRIPE_CATALOG.starter.prices.monthly.amountCents / 100,
    yearlyDiscount: cycleDiscount("starter", "annual"),
    sixMonthDiscount: cycleDiscount("starter", "sixMonth"),
    features: {
      included: [
        "Agenda online inteligente",
        "Link de agendamento personalizado",
        "Lembretes automáticos no WhatsApp",
        "Controle de caixa simples",
        "Cadastro de clientes",
        "Relatórios básicos",
      ],
      excluded: [
        "IA Sofia (atendimento 24h)",
        "Gestão de estoque e comandas",
        "Campanhas de marketing",
        "Relatórios gerenciais avançados",
        "Suporte por gerente de conta",
      ],
    },
  },
  {
    id: "pro",
    name: "2 a 5 Profissionais",
    professionalRange: "O negócio de bairro que cresceu",
    description: "Automatize o atendimento e a gestão da equipe.",
    monthlyPrice: STRIPE_CATALOG.pro.prices.monthly.amountCents / 100,
    yearlyDiscount: cycleDiscount("pro", "annual"),
    sixMonthDiscount: cycleDiscount("pro", "sixMonth"),
    features: {
      included: [
        "Tudo do plano Starter",
        "IA Sofia atendendo 24h por dia",
        "Comissões automáticas por serviço",
        "Programa de fidelidade e cashback",
        "Sinal via PIX contra no-show",
        "Campanhas de reativação",
        "App exclusivo para o cliente",
      ],
      excluded: [
        "Gestão de estoque e comandas",
        "Relatórios gerenciais avançados",
        "Suporte por gerente de conta",
      ],
      highlighted: ["IA Sofia atendendo 24h por dia"],
    },
  },
  {
    id: "premium",
    name: "6 a 15 Profissionais",
    professionalRange: "Operação robusta com equipe",
    description: "Controle total da operação e performance da equipe.",
    monthlyPrice: STRIPE_CATALOG.premium.prices.monthly.amountCents / 100,
    yearlyDiscount: cycleDiscount("premium", "annual"),
    sixMonthDiscount: cycleDiscount("premium", "sixMonth"),
    features: {
      included: [
        "Tudo do plano Pro",
        "Gestão de estoque e comandas",
        "Metas de faturamento por profissional",
        "Clube de assinatura recorrente",
        "Relatórios gerenciais avançados",
        "Perfis de acesso granulares",
      ],
      excluded: ["Suporte por gerente de conta"],
      highlighted: ["Gestão de estoque e comandas", "Metas de faturamento"],
    },
  },
  {
    id: "enterprise",
    name: "+15 Profissionais",
    professionalRange: "Rede e multi-unidades",
    description: "Inteligência para gerir múltiplos negócios.",
    monthlyPrice: STRIPE_CATALOG.enterprise.prices.monthly.amountCents / 100,
    yearlyDiscount: cycleDiscount("enterprise", "annual"),
    sixMonthDiscount: cycleDiscount("enterprise", "sixMonth"),
    features: {
      included: [
        "Tudo do plano Premium",
        "Gestão multi-unidades consolidada",
        "Painel de rede em tempo real",
        "Gerente de conta dedicado",
        "Integrações via API",
        "Onboarding assistido pela equipe",
      ],
      excluded: [],
      highlighted: ["Multi-unidade consolidada", "Gerente de conta dedicado"],
    },
  },
];
