/**
 * Planos comerciais do DZ23 (conteúdo) + preços vindos do catálogo canônico da Stripe.
 *
 * PREÇO NÃO É DEFINIDO AQUI. `monthlyPrice`, `yearlyDiscount` e `sixMonthDiscount`
 * são derivados de `@/data/stripe-catalog`, que é a fonte única compartilhada entre
 * DZ23 Barber e DZ23 Beleza (mesmos `price_id` da Stripe nos dois sites).
 */
import type { FeatureKey } from "@/lib/financeiro/entitlements";
import {
  PLAN_TIERS,
  STRIPE_CATALOG,
  cycleDiscount,
  priceFor,
  type BillingCycle,
  type PlanTier,
} from "@/data/stripe-catalog";

interface PlanDef {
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

/**
 * Funções de TODO plano pago (decisão da dona, 2026-11-24): o que muda entre os
 * planos é só a quantidade de profissionais. Espelha `plan_entitlements` no banco,
 * onde todo nível pago tem as mesmas funções e só `profissionais_limite` varia.
 * Não prometer aqui o que o produto não dá, nem esconder o que ele dá.
 */
export const FUNCOES_DE_TODO_PLANO = [
  // G6, item 4: o sinal via Pix vem primeiro e em destaque (é o ganho em dinheiro)
  "Sinal via Pix contra falta",
  "Agenda online e link de agendamento",
  "Lembretes automáticos no WhatsApp",
  "Clientes e programa de fidelidade",
  "Caixa, comandas e estoque",
  "Comissões e metas do mês por profissional (valor e atendimentos)",
  "Campanhas e automações",
  "Relatórios básicos e gerenciais",
  "Perfis de acesso por função",
] as const;

/**
 * Cada promessa da página aponta para as funções de `plan_entitlements` que a
 * cumprem (o tipo FeatureKey recusa chave inexistente; o teste recusa promessa
 * sem função). Promessa nova sem função correspondente não compila nem passa.
 */
export const FUNCOES_DA_PROMESSA: Record<(typeof FUNCOES_DE_TODO_PLANO)[number], FeatureKey[]> = {
  "Agenda online e link de agendamento": ["agenda", "link_agendamento"],
  "Lembretes automáticos no WhatsApp": ["lembretes", "whatsapp"],
  "Clientes e programa de fidelidade": ["clientes", "fidelidade"],
  "Caixa, comandas e estoque": ["caixa", "comandas", "estoque"],
  "Comissões e metas do mês por profissional (valor e atendimentos)": [
    "comissoes",
    "metas_faturamento",
  ],
  "Sinal via Pix contra falta": ["pagamento_sinal"],
  "Campanhas e automações": ["marketing", "automacoes"],
  "Relatórios básicos e gerenciais": ["relatorios_basicos", "relatorios_avancados"],
  "Perfis de acesso por função": ["acessos_granulares"],
};

/**
 * Funções que plan_entitlements libera mas a página de preços NÃO anuncia, com o
 * motivo. O teste exige que toda função liberada esteja numa promessa ou aqui:
 * nada some da página sem decisão registrada. Ficam fora até serem conferidas na
 * tela como prontas para venda (não prometer o que não foi verificado).
 */
export const FUNCOES_NAO_ANUNCIADAS: Partial<Record<FeatureKey, string>> = {
  profissionais_limite: "é a capacidade, mostrada à parte em cada plano",
  app_cliente: "app do cliente ainda não conferido na tela para venda",
  clube_assinatura: "clube de assinatura ainda não conferido na tela para venda",
  multi_unidade: "gestão multi-unidades ainda não conferida na tela para venda",
  api: "integrações via API ainda não conferidas para venda",
  gerente_conta: "atendimento humano dedicado não é função do produto",
  blog: "blog é da plataforma, não da loja",
  marketplace: "presença no marketplace é da plataforma, não um recurso vendido",
  cupons: "cupons ainda não conferidos na tela para venda",
  pacotes: "pacotes ainda não conferidos na tela para venda",
  google_calendar: "integração com Google Agenda ainda não conferida para venda",
  sofia:
    "Sofia no WhatsApp só volta à página depois do I1 (WhatsApp da Sofia validado ponta a ponta)",
};

/**
 * Profissionais ativos de cada plano vendido (null = sem limite). O único lugar do app com esses números, porque a
 * página de preços é pública e não lê o banco. Quem barra é o banco, por `plan_entitlements`; o teste recusa diferença.
 */
export const CAPACIDADE: Record<PlanTier, number | null> = {
  starter: 1,
  pro: 5,
  premium: 15,
  enterprise: null,
};

function nomeDaFaixa(id: PlanTier): string {
  const anterior = PLAN_TIERS[PLAN_TIERS.indexOf(id) - 1];
  const abaixo = anterior ? (CAPACIDADE[anterior] ?? 0) : 0;
  const ate = CAPACIDADE[id];
  if (ate === null) return `+${abaixo} Profissionais`;
  return ate === 1 ? "1 Profissional" : `${abaixo + 1} a ${ate} Profissionais`;
}

function capacidadeNaAgenda(ate: number | null): string {
  if (ate === null) return "Profissionais sem limite";
  return ate === 1 ? "1 profissional na agenda" : `Até ${ate} profissionais na agenda`;
}

function plano(id: PlanTier, professionalRange: string, description: string): PlanDef {
  const capacidade = capacidadeNaAgenda(CAPACIDADE[id]);
  return {
    id,
    name: nomeDaFaixa(id),
    professionalRange,
    description,
    monthlyPrice: STRIPE_CATALOG[id].prices.monthly.amountCents / 100,
    yearlyDiscount: cycleDiscount(id, "annual"),
    sixMonthDiscount: cycleDiscount(id, "sixMonth"),
    features: {
      included: [capacidade, ...FUNCOES_DE_TODO_PLANO],
      excluded: [],
      highlighted: [capacidade, "Sinal via Pix contra falta"],
    },
  };
}

export const PLANS: PlanDef[] = [
  plano(
    "starter",
    "Pra quem tá começando sozinho",
    "As mesmas funções de todo plano, para o profissional autônomo.",
  ),
  plano(
    "pro",
    "O negócio de bairro que cresceu",
    "As mesmas funções de todo plano, para uma equipe pequena.",
  ),
  plano(
    "premium",
    "Operação robusta com equipe",
    "As mesmas funções de todo plano, para uma equipe grande.",
  ),
  plano(
    "enterprise",
    "Equipe grande, sem teto de profissionais",
    "As mesmas funções de todo plano, sem limite de profissionais.",
  ),
];

/** Capacidade em poucas palavras, para a coluna estreita da tabela comparativa. */
function capacidadeCurta(ate: number | null): string {
  if (ate === null) return "Ilimitados";
  return ate === 1 ? "1" : `Até ${ate}`;
}

/**
 * Linhas da tabela "Compare os Planos", DERIVADAS de PLANS: a capacidade muda,
 * as funções são as mesmas em todos. Não digitar a tabela à mão (ela já
 * contradisse os cards uma vez).
 */
export const COMPARACAO_DE_PLANOS: Array<{ label: string; values: Array<string | boolean> }> = [
  {
    label: "Profissionais",
    values: PLANS.map((p) => capacidadeCurta(CAPACIDADE[p.id])),
  },
  ...FUNCOES_DE_TODO_PLANO.map((f) => ({
    label: f,
    values: PLANS.map((p) => p.features.included.includes(f)),
  })),
];
