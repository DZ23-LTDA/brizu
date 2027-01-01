import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STRIPE_CATALOG } from "@/data/stripe-catalog";
import { mensalidadeCentavos, planoVendido } from "@/lib/financeiro/billing/catalog";
import {
  AVISO_LIMITE_DE_PROFISSIONAIS,
  mensagemDeErroParaTela,
} from "@/lib/comum/mensagem-de-erro";
import {
  cartoesDosPlanos,
  nomeDoPlanoGravado,
  prazoDoExcesso,
  textoDoLimite,
} from "@/lib/plataforma/licencas";

// R64: a tela da plataforma tinha a própria lista de limites (3, 8, 20), diferente do banco (1, 5, 15), sem o Premium.
// O número do limite mora em plan_entitlements; o app só o repete em CAPACIDADE (página de preços, pública), e
// planos-mesmas-funcoes.test.ts confere um com o outro.

const PLANO = "free|starter|growth|pro|business|premium|enterprise";
/** número amarrado a um plano, texto com quantidade de profissionais, ou lista de planos escrita à mão */
const PROIBIDOS = [
  // "deepseek-v4-pro" é modelo de IA, não o plano pro
  new RegExp(`(?<!deepseek-v4-)\\b(${PLANO})["']?\\s*:\\s*(\\{[^}]*?:\\s*)?\\d`),
  /\d+\s+profissiona(l|is)\b/i,
  /\b(professionals|profissionais)(_limit|_limite)?\s*:\s*\d/,
  new RegExp(`["'](${PLANO})["']\\s*,\\s*["'](${PLANO})["']\\s*,\\s*["'](${PLANO})["']`),
];
/** os dois catálogos: a capacidade e o que a Stripe vende; e a lista de planos vendidos, derivada deles */
const FONTES = [
  "src/data/planos.ts",
  "src/data/stripe-catalog.ts",
  "src/lib/financeiro/billing/catalog.ts",
];

const semComentario = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
const reprova = (codigo: string) => PROIBIDOS.some((r) => r.test(semComentario(codigo)));

describe("limite do plano: uma fonte só", () => {
  it("nenhuma tela nem função do app escreve limite ou lista de planos à mão", () => {
    const arquivos = readdirSync("src", { recursive: true })
      .map((f) => `src/${String(f).replaceAll("\\", "/")}`)
      .filter((f) => /\.tsx?$/.test(f));
    expect(arquivos.length).toBeGreaterThan(500);
    const culpados = arquivos.filter(
      (f) => !FONTES.includes(f) && reprova(readFileSync(f, "utf8")),
    );
    expect(culpados).toEqual([]);
  });

  it("a varredura pega as formas que já existiram", () => {
    for (const forma of [
      "  starter: { professionals: 3, appointments_month: 300 },",
      "  growth: 19900,",
      'plan: z.enum(["starter", "growth", "business", "enterprise"])',
      "<p>Até 5 profissionais</p>",
      "const max = { profissionais: 15 };",
    ])
      expect(reprova(forma), forma).toBe(true);
    for (const forma of [
      '  starter: "Starter",',
      "// até 5 profissionais",
      'z.enum(["grant", "trial"])',
    ])
      expect(reprova(forma), forma).toBe(false);
  });

  it("no banco, só o esquema inicial e a 20261124003335 falam de profissionais_limite", () => {
    const pasta = "supabase/migrations";
    const citam = readdirSync(pasta).filter((f) =>
      readFileSync(`${pasta}/${f}`, "utf8").includes("profissionais_limite'"),
    );
    expect(citam.map((f) => f.slice(0, 14))).toEqual(["20261124000000", "20261124003335"]);
  });
});

describe("Licenças e Planos", () => {
  const planos = [
    { tier: "enterprise", limite: null },
    { tier: "premium", limite: 15 },
    { tier: "starter", limite: 1 },
    { tier: "free", limite: 0 },
    { tier: "starter", limite: 1 },
  ];

  it("mostra os planos do banco em ordem, com o Premium, e não esconde o valor estranho no gratuito", () => {
    expect(cartoesDosPlanos(planos, ["premium", "PREMIUM", "free", "", null, "ouro"])).toEqual([
      { chave: "free", nome: "Grátis", limite: "não inclui profissionais", quantos: 1 },
      { chave: "starter", nome: "Starter", limite: "até 1", quantos: 0 },
      { chave: "premium", nome: "Premium", limite: "até 15", quantos: 2 },
      { chave: "enterprise", nome: "Enterprise", limite: "sem limite", quantos: 0 },
      {
        chave: "Sem plano gravado",
        nome: "Sem plano gravado",
        limite: "não ativa profissionais",
        quantos: 2,
      },
      {
        chave: "Plano desconhecido: ouro",
        nome: "Plano desconhecido: ouro",
        limite: "não ativa profissionais",
        quantos: 1,
      },
    ]);
  });

  it("ramos com limites diferentes aparecem os dois", () => {
    const [cartao] = cartoesDosPlanos(
      [
        { tier: "pro", limite: 5 },
        { tier: "pro", limite: 6 },
      ],
      [],
    );
    expect(cartao!.limite).toBe("até 5 ou até 6");
  });

  it("plano vazio ou desconhecido não vira gratuito", () => {
    expect(nomeDoPlanoGravado("Free", planos)).toEqual({ conhecido: true, nome: "Grátis" });
    expect(nomeDoPlanoGravado(" ", planos).conhecido).toBe(false);
    expect(nomeDoPlanoGravado("constructor", planos).conhecido).toBe(false);
    expect(textoDoLimite(0)).toBe("não inclui profissionais");
  });

  it("a plataforma lê o prazo de quem passou do limite: ainda não visto, correndo e vencido", () => {
    const ate = "2027-01-25T15:00:00Z";
    expect(prazoDoExcesso(null)).toBe("a dona ainda não viu o aviso");
    expect(prazoDoExcesso(ate, new Date("2027-01-10T15:00:00Z"))).toBe("prazo até 25/01/2027");
    expect(prazoDoExcesso(ate, new Date("2027-02-10T15:00:00Z"))).toBe(
      "prazo vencido em 25/01/2027",
    );
  });
});

describe("plano gravado e recusa do banco", () => {
  it("plano antigo vale o vendido que o substituiu; gratuito e desconhecido não são vendidos", () => {
    expect(
      ["growth", "Business", "premium", "free", "constructor", null].map(planoVendido),
    ).toEqual(["pro", "premium", "premium", null, null, null]);
  });

  it("a receita por mês vem do preço do ciclo, com o Premium, e o gratuito não soma", () => {
    const { monthly, sixMonth, annual } = STRIPE_CATALOG.premium.prices;
    expect(mensalidadeCentavos("premium", "monthly")).toBe(monthly.amountCents);
    expect(mensalidadeCentavos("business", null)).toBe(monthly.amountCents);
    expect(mensalidadeCentavos("premium", "sixMonth")).toBe(Math.round(sixMonth.amountCents / 6));
    expect(mensalidadeCentavos("premium", "yearly")).toBe(Math.round(annual.amountCents / 12));
    expect([mensalidadeCentavos("free", "monthly"), mensalidadeCentavos("ouro", null)]).toEqual([
      0, 0,
    ]);
  });

  it("a recusa do limite vira o aviso próprio, não o texto padrão nem 'sem permissão'", () => {
    const doBanco = { message: "limite_de_profissionais", code: "23514", details: "limite: 1" };
    expect(mensagemDeErroParaTela(doBanco)).toBe(AVISO_LIMITE_DE_PROFISSIONAIS);
  });
});
