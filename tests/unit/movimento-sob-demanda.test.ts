import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Dimensão 5, F5c: o framer-motion completo (~35 KB br) saiu do pré-carregamento
 * da home, do /planos e do /funcionalidades. Quem anima usa `m` dentro do
 * MovimentoSobDemanda (LazyMotion com os recursos sob demanda). Um `motion`
 * importado em qualquer arquivo traria o pacote inteiro de volta.
 */
// fileURLToPath: espaço, acento e letra de unidade do Windows no caminho
const RAIZ = fileURLToPath(new URL("../../", import.meta.url));

function arquivosDe(pasta: string): string[] {
  return readdirSync(join(RAIZ, pasta), { recursive: true, encoding: "utf8" })
    .filter((f) => /\.(ts|tsx)$/.test(f))
    .map((f) => join(pasta, f));
}

const ARQUIVOS = arquivosDe("src");
const DO_FRAMER = /import\s*\{([^}]*)\}\s*from\s*["']framer-motion["']/g;

describe("framer-motion só com os recursos sob demanda", () => {
  it("a varredura acha quem importa do framer-motion", () => {
    const usam = ARQUIVOS.filter((f) =>
      readFileSync(join(RAIZ, f), "utf8").includes("framer-motion"),
    );
    expect(usam.length).toBeGreaterThanOrEqual(4);
  });

  it.each(ARQUIVOS)("%s: não importa o motion completo", (arquivo) => {
    const codigo = readFileSync(join(RAIZ, arquivo), "utf8");
    for (const [, nomes] of codigo.matchAll(DO_FRAMER)) {
      const valores = nomes!
        .split(",")
        .map((n) => n.trim())
        .filter((n) => n && !n.startsWith("type "));
      expect(valores.map((n) => n.split(/\s+as\s+/)[0])).not.toContain("motion");
    }
    expect(codigo).not.toMatch(/from\s*["']framer-motion\/client["']/);
  });

  it("quem usa <m.…> está embrulhado pelo MovimentoSobDemanda no mesmo arquivo", () => {
    for (const arquivo of ARQUIVOS) {
      const codigo = readFileSync(join(RAIZ, arquivo), "utf8");
      if (/<m\.[a-z]/.test(codigo)) expect(codigo, arquivo).toContain("<MovimentoSobDemanda>");
    }
  });
});
