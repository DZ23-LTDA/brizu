import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BILLING_CYCLES,
  LEGACY_PRICE_IDS,
  PLAN_TIERS,
  priceFor,
  STRIPE_CATALOG,
} from "@/data/stripe-catalog";
import {
  explicacoes,
  numerosDaPlataforma,
  type ResumoDaPlataforma,
} from "@/lib/plataforma/numeros-da-plataforma";

/* As contas do painel da plataforma (R63, 20261124003592): preço só do catálogo vendido. */
type Grupo = ResumoDaPlataforma["ativas"][number];
const grupo = (g: Partial<Grupo>): Grupo => ({
  plano: "pro",
  ciclo: "monthly",
  origem: "woovi",
  preco: null,
  vencida: false,
  quantidade: 1,
  ...g,
});
function resumo(
  ativas: Grupo[],
  lojas: Partial<ResumoDaPlataforma["lojas"]> = {},
  movimento = { receitas_centavos: 0, devolucoes_centavos: 0 },
): ResumoDaPlataforma {
  return {
    lojas: {
      total: 0,
      ativas: ativas.reduce((s, g) => s + g.quantidade, 0),
      em_teste: 0,
      atrasadas: 0,
      canceladas: 0,
      suspensas: 0,
      novas_30d: 0,
      novas_30d_anteriores: 0,
      testes_terminados: 0,
      testes_que_ficaram: 0,
      canceladas_30d_aprox: 0,
      ...lojas,
    },
    movimento_30d: movimento,
    ativas,
  };
}
const contas = (...a: Parameters<typeof resumo>) => numerosDaPlataforma(resumo(...a));

describe("MRR pelo catálogo vendido", () => {
  const GRAVADO = { monthly: "monthly", sixMonth: "sixMonth", annual: "yearly" } as const;
  const MESES = { monthly: 1, sixMonth: 6, annual: 12 } as const;
  for (const plano of PLAN_TIERS) {
    for (const ciclo of BILLING_CYCLES) {
      it(`${plano} ${ciclo}: o preço dividido pelos meses`, () => {
        const n = contas([grupo({ plano, ciclo: GRAVADO[ciclo] })]);
        expect(n.mrr_cents).toBe(Math.round(priceFor(plano, ciclo).amountCents / MESES[ciclo]));
        expect(n.mrr_cents).toBeGreaterThan(0);
      });
    }
  }

  it("anual do pro soma R$ 76,93 por mês, vezes a quantidade; ARR é 12 vezes", () => {
    const n = contas([grupo({ ciclo: "yearly", quantidade: 3 })]);
    expect(n.mrr_cents).toBe(3 * 7693);
    expect(n.arr_cents).toBe(3 * 7693 * 12);
  });

  it("nomes antigos de ciclo valem o mesmo que os de hoje", () => {
    const mrr = (ciclo: string) => contas([grupo({ ciclo })]).mrr_cents;
    for (const c of ["annual", "year"]) expect(mrr(c)).toBe(mrr("yearly"));
    for (const c of ["semiannual", "six_month", "sixmonth"]) expect(mrr(c)).toBe(mrr("sixMonth"));
  });

  it("liberado, grátis, vencido, sem origem e sem preço ficam fora da soma e são contados", () => {
    const n = contas([
      grupo({ quantidade: 2 }),
      grupo({ origem: "manual", quantidade: 3 }),
      grupo({ plano: "free", ciclo: null, origem: null, quantidade: 4 }),
      grupo({ vencida: true, quantidade: 9 }),
      grupo({ origem: null, quantidade: 10 }),
      grupo({ origem: "stripe", preco: Object.keys(LEGACY_PRICE_IDS)[0], quantidade: 5 }),
      grupo({ plano: "growth", quantidade: 6 }),
      grupo({ ciclo: null, quantidade: 7 }),
      grupo({ ciclo: "constructor", quantidade: 8 }),
    ]);
    expect(n.mrr_cents).toBe(2 * 10990);
    expect(n.fora_do_mrr).toEqual({
      liberadas: 3,
      gratis: 4,
      vencidas: 9,
      sem_origem: 10,
      preco_antigo: 5,
      sem_preco: 21,
    });
    expect(n.counts.active).toBe(54);
    // ARPU só com quem paga um valor conhecido
    expect(n.arpu_cents).toBe(10990);
    expect(explicacoes(n).mrr).toEqual([
      "O que as assinaturas ativas pagam por mês, pelo preço do catálogo.",
      "21 sem preço reconhecido",
      "5 com preço antigo, valor não registrado",
      "10 sem forma de pagamento registrada",
      "9 com o período pago vencido",
    ]);
    expect(explicacoes(n).ativos).toEqual([
      "Estabelecimentos com o plano ativo.",
      "3 liberados sem cobrança",
      "4 no plano Grátis",
    ]);
  });

  it("assinatura do cartão com o preço de hoje entra na soma", () => {
    const preco = STRIPE_CATALOG.premium.prices.monthly.priceId;
    expect(contas([grupo({ plano: "premium", origem: "stripe", preco })]).mrr_cents).toBe(16450);
  });
});

describe("sem dados, cancelamento e movimento", () => {
  it("quem paga sem valor conhecido não vira zero", () => {
    const n = contas([grupo({ plano: "growth" })]);
    expect([n.mrr_cents, n.arr_cents, n.arpu_cents]).toEqual([null, null, null]);
  });

  it("não há valor de cliente estimado", () => {
    expect(Object.keys(contas([grupo({})]))).not.toContain("ltv_cents");
  });

  it("a devolução desconta, e as vendas negativas aparecem negativas, com a explicação", () => {
    const negativo = contas([], {}, { receitas_centavos: 1000, devolucoes_centavos: 4000 });
    expect(negativo.gmv_30d_cents).toBe(-3000);
    expect(explicacoes(negativo).gmv).toContain(
      "Devoluções de vendas antigas entraram neste período.",
    );
    const positivo = contas([], {}, { receitas_centavos: 9000, devolucoes_centavos: 4000 });
    expect(positivo.gmv_30d_cents).toBe(5000);
    expect(explicacoes(positivo).gmv).toHaveLength(1);
  });

  it("plataforma vazia: zero onde é fato, sem dados onde não há base", () => {
    const n = contas([]);
    expect(n.mrr_cents).toBe(0);
    expect([n.arpu_cents, n.trial_conversion_rate, n.churn_rate_30d]).toEqual([null, null, null]);
  });

  it("cancelamento e conversão saem das contagens", () => {
    const n = contas([grupo({ quantidade: 9 })], {
      canceladas_30d_aprox: 1,
      testes_terminados: 4,
      testes_que_ficaram: 1,
    });
    expect([n.churn_rate_30d, n.trial_conversion_rate]).toEqual([10, 25]);
  });

  it("um só liberado fica no singular, e o suspenso aparece", () => {
    const n = contas([grupo({ origem: "manual" })], { suspensas: 2 });
    expect(explicacoes(n).ativos.slice(1)).toEqual([
      "1 liberado sem cobrança",
      "2 suspensos pela plataforma",
    ]);
  });
});

it("não existe segunda tabela de preços: valor por plano só no catálogo", () => {
  // `starter: 9900` e parentes: nome de plano seguido de um número de centavos ou reais
  const PRECO = /\b(starter|pro|premium|enterprise|growth|business)["']?\s*:\s*\d[\d_]*[\d.]{2,}/;
  expect("  starter: 9900,").toMatch(PRECO);
  expect(`"pro": 109.9`).toMatch(PRECO);
  const achados = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith("stripe-catalog.ts"))
    .filter((f) => PRECO.test(readFileSync(join("src", f), "utf8")));
  expect(achados).toEqual([]);
});
