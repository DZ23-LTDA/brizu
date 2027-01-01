import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PLANOS_ANTIGOS } from "@/lib/financeiro/billing/catalog";
import { PLAN_TIERS, STRIPE_CATALOG } from "@/data/stripe-catalog";
import {
  CAPACIDADE,
  COMPARACAO_DE_PLANOS,
  FUNCOES_DA_PROMESSA,
  FUNCOES_DE_TODO_PLANO,
  FUNCOES_NAO_ANUNCIADAS,
  PLANS,
} from "@/data/planos";

// Decisão da dona (2026-11-24): todo plano pago tem todas as funções; só muda a
// quantidade de profissionais. A página de preços não pode prometer menos (nem
// mais) do que o produto entrega em plan_entitlements.

const PASTA = "supabase/migrations";
const INICIAL = "20261124000000_brizu_schema_inicial.sql";
const PAGOS = ["starter", "pro", "premium", "enterprise"];
const RAMOS = ["BARBER", "BEAUTY"];

type Linha = { vertical: string; tier: string; feature: string; incluida: boolean; limite: string };

/** Linhas de plan_entitlements da carga inicial (COPY ... FROM stdin). Falha fechado. */
function acessosDoBanco(): Linha[] {
  const sql = readFileSync(`${PASTA}/${INICIAL}`, "utf8").replace(/\r\n/g, "\n");
  // Todos os blocos (não só o primeiro); cada um com cabeçalho, linhas e terminador "\.".
  const blocos = [...sql.matchAll(/^COPY public\.plan_entitlements \(([^)]+)\) FROM stdin;\n/gm)];
  expect(blocos.length, "bloco COPY de plan_entitlements").toBe(1);
  const cab = blocos[0];
  const colunas = cab[1].split(",").map((c) => c.trim());
  const ini = cab.index + cab[0].length;
  const fim = sql.indexOf("\\.\n", ini);
  expect(fim, "terminador do COPY").toBeGreaterThan(ini);
  expect(sql[fim - 1], "terminador no começo da linha").toBe("\n");
  const col = (nome: string) => {
    const i = colunas.indexOf(nome);
    expect(i, `coluna ${nome}`).toBeGreaterThanOrEqual(0);
    return i;
  };
  const [cV, cT, cF, cI, cL] = ["vertical", "tier", "feature", "included", "limit_value"].map(col);
  const linhas = sql
    .slice(ini, fim - 1)
    .split("\n")
    .map((l) => l.split("\t"));
  expect(linhas.length, "bloco COPY vazio").toBeGreaterThan(0);
  for (const c of linhas) expect(c.length).toBe(colunas.length);
  const chaves = linhas.map((c) => `${c[cV]}/${c[cT]}/${c[cF]}`);
  expect(new Set(chaves).size, "linha duplicada em plan_entitlements").toBe(chaves.length);
  return linhas.map((c) => ({
    vertical: c[cV],
    tier: c[cT],
    feature: c[cF],
    incluida: c[cI] === "t",
    limite: c[cL],
  }));
}

const linhas = acessosDoBanco();
const linha = (vertical: string, tier: string, feature: string) =>
  linhas.find((x) => x.vertical === vertical && x.tier === tier && x.feature === feature);

describe("página de planos: mesmas funções em todo plano pago", () => {
  it("só o bloco COPY da carga inicial grava plan_entitlements (nada mais muda o que o teste lê)", () => {
    // Normaliza: sem comentários, sem aspas de identificador, minúsculo, sem espaço em
    // volta do ponto. Pega INSERT, UPDATE, DELETE [ONLY], MERGE, TRUNCATE [TABLE]
    // (inclusive em lista), COPY ... FROM e qualquer schema. Limite conhecido: SQL
    // dinâmico montado por format() não é visto; por isso também falha se a tabela
    // aparecer dentro de EXECUTE. Seeds fora de supabase/migrations não são lidos
    // (hoje não há nenhum).
    const normalizar = (s: string) =>
      s
        .replace(/\r\n/g, "\n")
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .replace(/--[^\n]*/g, " ")
        .replace(/"/g, "")
        .replace(/\s*\.\s*/g, ".")
        .toLowerCase();
    const escrita =
      /\b(insert\s+into|merge\s+into|update|delete\s+from|truncate(\s+table)?(\s+only)?(\s+[\w.]+\s*,)*|copy)\s+(only\s+)?(\w+\.)?plan_entitlements\b(?!\s*(\([^)]*\))?\s+to\b)/;
    const dinamico = /\bexecute\b[^;]*plan_entitlements/;
    const grava = (s: string) => escrita.test(s) || dinamico.test(s);
    const arquivos = readdirSync(PASTA, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".sql"));
    const gravam = arquivos.filter((f) => {
      let s = readFileSync(`${PASTA}/${f}`, "utf8").replace(/\r\n/g, "\n");
      if (f === INICIAL) {
        // tira só o bloco COPY que o teste lê; o resto do arquivo também é varrido
        s = s.replace(
          /^COPY public\.plan_entitlements \([^)]+\) FROM stdin;\n[\s\S]*?\n\\\.\n/m,
          "",
        );
      }
      return grava(normalizar(s));
    });
    expect(gravam).toEqual([]);
  });

  it("nenhum plano lista função excluída nem promete o que está fora da página", () => {
    // Termos das funções em FUNCOES_NAO_ANUNCIADAS: não podem aparecer em nenhum texto do plano.
    const proibido =
      /todas as funções|multi.?unidade|\bapi\b|integra[çc]|app (do|para o) cliente|clube|assinatura|cupo|pacote|google|gerente|marketplace|blog/i;
    for (const p of PLANS) {
      expect(p.features.excluded).toEqual([]);
      for (const texto of [p.name, p.professionalRange, p.description, ...p.features.included])
        expect(texto, `${p.id}: ${texto}`).not.toMatch(proibido);
    }
  });

  it("o que muda é só a capacidade de profissionais (1, 5, 15, sem limite)", () => {
    expect(PLANS.map((p) => p.features.included[0])).toEqual([
      "1 profissional na agenda",
      "Até 5 profissionais na agenda",
      "Até 15 profissionais na agenda",
      "Profissionais sem limite",
    ]);
    for (const p of PLANS) expect(p.features.included.slice(1)).toEqual([...FUNCOES_DE_TODO_PLANO]);
  });

  it("toda promessa aponta para ao menos uma função do banco", () => {
    for (const promessa of FUNCOES_DE_TODO_PLANO) {
      expect(FUNCOES_DA_PROMESSA[promessa].length, promessa).toBeGreaterThan(0);
    }
  });

  it("toda função prometida está liberada em TODO plano pago, nos dois ramos", () => {
    const funcoes = new Set(Object.values(FUNCOES_DA_PROMESSA).flat());
    for (const vertical of RAMOS)
      for (const tier of PAGOS)
        for (const f of funcoes)
          expect(linha(vertical, tier, f)?.incluida, `${vertical}/${tier}/${f}`).toBe(true);
  });

  it("toda função liberada num plano pago está anunciada ou na lista de não anunciadas", () => {
    const anunciadas = new Set<string>(Object.values(FUNCOES_DA_PROMESSA).flat());
    const fora = new Set(Object.keys(FUNCOES_NAO_ANUNCIADAS));
    const sobrando = linhas.filter(
      (l) =>
        PAGOS.includes(l.tier) && l.incluida && !anunciadas.has(l.feature) && !fora.has(l.feature),
    );
    expect(sobrando.map((l) => `${l.vertical}/${l.tier}/${l.feature}`)).toEqual([]);
    for (const f of anunciadas)
      expect(fora.has(f), `${f} anunciada e fora ao mesmo tempo`).toBe(false);
    // Cada exceção é uma decisão: motivo escrito e chave que existe liberada no banco.
    for (const [f, motivo] of Object.entries(FUNCOES_NAO_ANUNCIADAS)) {
      expect((motivo ?? "").trim().length, `${f} sem motivo`).toBeGreaterThan(10);
      for (const tier of PAGOS)
        expect(linha("BARBER", tier, f), `${f} não existe no banco`).toBeDefined();
    }
  });

  it("a tabela comparativa é derivada dos planos: capacidade muda, funções iguais em todos", () => {
    expect(COMPARACAO_DE_PLANOS[0]).toEqual({
      label: "Profissionais",
      values: ["1", "Até 5", "Até 15", "Ilimitados"],
    });
    expect(COMPARACAO_DE_PLANOS.slice(1).map((r) => r.label)).toEqual([...FUNCOES_DE_TODO_PLANO]);
    for (const r of COMPARACAO_DE_PLANOS.slice(1))
      expect(r.values, r.label).toEqual(PLANS.map(() => true));
  });

  it("todo plano vendido tem limite no banco, igual ao da página de preços, nos dois ramos", () => {
    // \\N (NULL) = sem limite
    const noBanco = (vertical: string, tier: string) => {
      const l = linha(vertical, tier, "profissionais_limite");
      if (!l?.incluida) return "sem limite cadastrado";
      return l.limite === "\\N" ? null : Number(l.limite);
    };
    for (const vertical of RAMOS) {
      for (const tier of PLAN_TIERS)
        expect(noBanco(vertical, tier), `${vertical}/${tier}`).toBe(CAPACIDADE[tier]);
      // plano antigo vale o mesmo que o vendido que o substituiu
      for (const [antigo, vendido] of Object.entries(PLANOS_ANTIGOS))
        expect(noBanco(vertical, antigo), `${vertical}/${antigo}`).toBe(CAPACIDADE[vendido]);
    }
  });

  it("o nome do plano na página é o do produto na Stripe", () => {
    expect(PLANS.map((p) => [p.id, p.name])).toEqual(
      PLAN_TIERS.map((t) => [t, STRIPE_CATALOG[t].label]),
    );
  });
});
