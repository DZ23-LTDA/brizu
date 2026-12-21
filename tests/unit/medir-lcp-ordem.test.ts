import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { lerVariantes, ordemDasMedicoes } from "../../scripts/ci/medir-lcp-ordem.mjs";

/*
 * Modo A/B do medir-desempenho (dimensão 5): base e alvo no mesmo runner,
 * intercalados. Sem isso, os pares de medição caíam em máquinas de classes
 * diferentes (17% e 19% nas duas tentativas de 5672f558 × 8d1477f1).
 */

describe("lerVariantes", () => {
  it("lê nome=url na ordem dada e guarda só a origem", () => {
    expect(lerVariantes("base=https://localhost:4432/, alvo=https://localhost:4431")).toEqual([
      { nome: "base", url: "https://localhost:4432" },
      { nome: "alvo", url: "https://localhost:4431" },
    ]);
  });

  it.each([
    ["vazio", ""],
    ["uma só", "base=https://localhost:4432"],
    ["nome inválido", "Base=https://a.test,alvo=https://b.test"],
    ["sem nome", "=https://a.test,alvo=https://b.test"],
    ["repetida", "base=https://a.test,base=https://b.test"],
    ["endereço inválido", "base=nada,alvo=https://b.test"],
    ["protocolo errado", "base=file:///etc/passwd,alvo=https://b.test"],
  ])("recusa %s", (_caso, texto) => {
    expect(() => lerVariantes(texto)).toThrow();
  });
});

describe("ordemDasMedicoes", () => {
  const variantes = ["base", "alvo"];
  const ordem = ordemDasMedicoes({
    execucoes: 5,
    metodos: ["devtools", "simulate"],
    paginas: ["home", "loja"],
    variantes,
  });

  it("mede cada variante o mesmo número de vezes, em todas as combinações", () => {
    expect(ordem).toHaveLength(5 * 2 * 2 * 2);
    for (const v of variantes) {
      const dela = ordem.filter((o) => o.variante === v);
      expect(dela).toHaveLength(20);
      expect(new Set(dela.map((o) => `${o.execucao}-${o.metodo}-${o.pagina}`)).size).toBe(20);
    }
  });

  it("intercala: as duas variantes da mesma página e método ficam lado a lado", () => {
    for (let i = 0; i < ordem.length; i += 2) {
      const [a, b] = [ordem[i], ordem[i + 1]];
      expect([a.execucao, a.metodo, a.pagina]).toEqual([b.execucao, b.metodo, b.pagina]);
      expect(a.variante).not.toBe(b.variante);
    }
  });

  it("inverte quem vem primeiro a cada execução, e cada uma abre metade das vezes", () => {
    const primeiras = ordem.filter((_, i) => i % 2 === 0);
    expect(primeiras.filter((o) => o.execucao === 1).every((o) => o.variante === "base")).toBe(
      true,
    );
    expect(primeiras.filter((o) => o.execucao === 2).every((o) => o.variante === "alvo")).toBe(
      true,
    );
    const abreBase = primeiras.filter((o) => o.variante === "base").length;
    expect(abreBase).toBe(12); // execuções 1, 3 e 5 (de 5): 3 × 4
  });

  it("sem variantes extras, uma só (modo simples) mede na ordem de sempre", () => {
    const simples = ordemDasMedicoes({
      execucoes: 2,
      metodos: ["devtools"],
      paginas: ["home", "loja"],
      variantes: [null],
    });
    expect(simples.map((o) => `${o.execucao}-${o.pagina}`)).toEqual([
      "1-home",
      "1-loja",
      "2-home",
      "2-loja",
    ]);
  });
});

describe("workflow medir-desempenho no modo A/B", () => {
  const yml = readFileSync(".github/workflows/medir-desempenho.yml", "utf8");

  it("recusa par com migrações ou semente diferentes (o banco é um só)", () => {
    expect(yml).toContain(
      'git diff --quiet "$BASE" "$ALVO" -- supabase/migrations scripts/demo/loja-demonstracao.sql',
    );
  });

  it("a base tem node_modules próprio (npm ci), nunca um link: a guarda do clean-build fica", () => {
    expect(yml).toContain(
      '(cd "$RUNNER_TEMP/base" && node scripts/verify-lock.mjs && npm ci --ignore-scripts --no-audit --no-fund)',
    );
    expect(yml).not.toMatch(/ln -s[^\n]*node_modules/);
  });

  it("passo anterior falho não roda medição, comparação nem primeiro horário", () => {
    const passo = (nome: string) => {
      const i = yml.indexOf(`- name: ${nome}`);
      return yml.slice(i, yml.indexOf("- name:", i + 1));
    };
    expect(passo("Measure LCP")).toContain("id: medir-lcp");
    expect(passo("Measure LCP")).not.toContain("if:");
    for (const nome of ["Compare base and target", "Measure time to first bookable slot"]) {
      expect(passo(nome)).toContain("steps.medir-lcp.outcome != 'skipped'");
    }
    expect(passo("Compare base and target")).toContain(
      "hashFiles('medicao-desempenho/base/resumo.json') != ''",
    );
  });

  it("o primeiro horário também mede intercalado, com o commit de cada versão", () => {
    expect(yml).toMatch(
      /VARIANTES="base=https:\/\/localhost:4432,alvo=https:\/\/localhost:4431" \\\n\s+COMMITS="base=\$AB_BASE,alvo=\$AB_ALVO" node scripts\/ci\/medir-primeiro-horario\.mjs/,
    );
    const script = readFileSync("scripts/ci/medir-primeiro-horario.mjs", "utf8");
    expect(script).toContain('from "./medir-lcp-ordem.mjs"');
  });

  it("qualquer passo que falhe mostra os logs dos dois proxies", () => {
    const passo = yml.slice(yml.indexOf("- name: App and proxy logs on failure"));
    expect(passo).toContain("if: failure()");
    expect(passo).toContain("docker logs --tail 100 proxy-h2 ||");
    expect(passo).toContain("docker logs --tail 100 proxy-h2-base");
  });

  it("aceita só o SHA completo como base e compara o par no fim", () => {
    expect(yml).toContain('[[ "$BASE" =~ ^[0-9a-f]{40}$ ]]');
    expect(yml).toContain("Use o SHA completo");
    expect(yml).toContain(
      "node scripts/ci/comparar-medicoes.mjs medicao-desempenho/base/resumo.json medicao-desempenho/alvo/resumo.json",
    );
  });
});
