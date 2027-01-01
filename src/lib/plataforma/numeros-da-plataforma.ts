/**
 * As contas do painel da plataforma, a partir das contagens do banco (brizu_plataforma_resumo,
 * migração 20261124003592). O preço vem só do catálogo vendido: nenhuma outra tabela de preços.
 */
import {
  LEGACY_PRICE_IDS,
  monthlyEquivalentCents,
  PLAN_TIERS,
  type BillingCycle,
  type PlanTier,
} from "@/data/stripe-catalog";

export type ResumoDaPlataforma = {
  lojas: {
    total: number;
    ativas: number;
    em_teste: number;
    atrasadas: number;
    canceladas: number;
    suspensas: number;
    novas_30d: number;
    novas_30d_anteriores: number;
    testes_terminados: number;
    testes_que_ficaram: number;
    canceladas_30d_aprox: number;
  };
  movimento_30d: { receitas_centavos: number; devolucoes_centavos: number };
  ativas: Array<{
    plano: string | null;
    ciclo: string | null;
    origem: string | null;
    /** `price_id` da assinatura do cartão */
    preco: string | null;
    /** o período pago já acabou */
    vencida: boolean;
    sem_cobranca?: boolean;
    quantidade: number;
  }>;
};

// `shops.plan_cycle` é texto livre: os nomes de hoje e os antigos que brizu_criar_override já reconhece
const CICLOS = new Map<string, BillingCycle>([
  ["monthly", "monthly"],
  ["sixMonth", "sixMonth"],
  ["semiannual", "sixMonth"],
  ["six_month", "sixMonth"],
  ["sixmonth", "sixMonth"],
  ["yearly", "annual"],
  ["annual", "annual"],
  ["year", "annual"],
]);

/** O valor por mês do catálogo, ou null: plano ou ciclo que ele não tem nunca vale zero calado. */
function valorPorMes(plano: string | null, ciclo: string | null): number | null {
  const cicloVendido = CICLOS.get(ciclo ?? "");
  if (!cicloVendido || !PLAN_TIERS.includes(plano as PlanTier)) return null;
  return monthlyEquivalentCents(plano as PlanTier, cicloVendido);
}

export function numerosDaPlataforma({ lojas, movimento_30d, ativas }: ResumoDaPlataforma) {
  let mrr = 0;
  let comValor = 0;
  const fora = {
    liberadas: 0,
    vencidas: 0,
    sem_origem: 0,
    sem_preco: 0,
    preco_antigo: 0,
  };
  for (const g of ativas) {
    if (g.origem === "manual" || g.sem_cobranca) fora.liberadas += g.quantidade;
    else if (g.vencida) fora.vencidas += g.quantidade;
    else if (!g.origem) fora.sem_origem += g.quantidade;
    else if (g.preco && Object.hasOwn(LEGACY_PRICE_IDS, g.preco)) fora.preco_antigo += g.quantidade;
    else {
      const valor = valorPorMes(g.plano, g.ciclo);
      if (valor === null) fora.sem_preco += g.quantidade;
      else {
        mrr += valor * g.quantidade;
        comValor += g.quantidade;
      }
    }
  }
  // só quem paga e não tem valor conhecido torna a soma desconhecida; ninguém pagando é zero de verdade
  const semValor = comValor === 0 && fora.sem_origem + fora.sem_preco + fora.preco_antigo > 0;
  const parte = (n: number, de: number) => (de > 0 ? (n / de) * 100 : null);

  return {
    /** null = sem dados */
    mrr_cents: semValor ? null : mrr,
    arr_cents: semValor ? null : mrr * 12,
    arpu_cents: comValor > 0 ? Math.round(mrr / comValor) : null,
    /** receitas menos devoluções; negativo quando se devolve mais do que se vende no período */
    gmv_30d_cents: movimento_30d.receitas_centavos - movimento_30d.devolucoes_centavos,
    fora_do_mrr: fora,
    counts: {
      total: lojas.total,
      active: lojas.ativas,
      trialing: lojas.em_teste,
      past_due: lojas.atrasadas,
      canceled: lojas.canceladas,
      suspended: lojas.suspensas,
    },
    growth: { new_30d: lojas.novas_30d, new_prev_30d: lojas.novas_30d_anteriores },
    trial_conversion_rate: parte(lojas.testes_que_ficaram, lojas.testes_terminados),
    /** aproximado: não se guarda a data do cancelamento */
    churn_rate_30d: parte(lojas.canceladas_30d_aprox, lojas.ativas + lojas.canceladas_30d_aprox),
  };
}

export type NumerosDaPlataforma = ReturnType<typeof numerosDaPlataforma>;

export const reais = (centavos: number | null) =>
  centavos === null
    ? "sem dados"
    : (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export const porcento = (valor: number | null) =>
  valor === null ? "sem dados" : `${valor.toFixed(1).replace(".", ",")}%`;

/** A regra de cada número, em uma linha, e o que ficou de fora dele. */
export function explicacoes({ fora_do_mrr: fora, gmv_30d_cents, counts }: NumerosDaPlataforma) {
  const se = (n: number, um: string, varios = um) =>
    n > 0 ? [`${n} ${n === 1 ? um : varios}`] : [];
  return {
    mrr: [
      "O que as assinaturas ativas pagam por mês, pelo preço do catálogo.",
      ...se(fora.sem_preco, "sem preço reconhecido"),
      ...se(fora.preco_antigo, "com preço antigo, valor não registrado"),
      ...se(fora.sem_origem, "sem forma de pagamento registrada"),
      ...se(fora.vencidas, "com o período pago vencido"),
    ],
    arr: ["A receita mensal vezes 12."],
    arpu: ["A receita mensal dividida pelas assinaturas com valor conhecido."],
    gmv: [
      "O que os estabelecimentos receberam em 30 dias, menos as devoluções (horário de Brasília).",
      ...(gmv_30d_cents < 0 ? ["Devoluções de vendas antigas entraram neste período."] : []),
    ],
    churn: [
      "Cancelados em 30 dias sobre ativos mais cancelados. Aproximado: vale a última mudança no cadastro.",
    ],
    conversao: [
      "Dos testes já terminados, quantos têm plano pago valendo hoje. Pré-cadastro não conta.",
    ],
    novos: ["Criados nos últimos 30 dias; entre parênteses, nos 30 anteriores."],
    ativos: [
      "Com o plano pago valendo, contando a carência do atraso.",
      ...se(fora.liberadas, "liberado sem cobrança", "liberados sem cobrança"),
      ...se(
        counts.suspended,
        "suspenso pela plataforma, fora da conta",
        "suspensos pela plataforma, fora da conta",
      ),
    ],
  };
}
