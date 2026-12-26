import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Cada roteiro .mjs com um .d.mts ao lado tem de exportar exatamente os valores (funções, constantes,
 * classes) que o .d.mts declara. O tsc não vê esse par: um export tirado do .mjs deixa a declaração
 * mentindo (quem importa pelo tipo compila e quebra ao rodar), e um export novo sem declaração
 * some do tipo. Os tipos (type, interface) só existem no .d.mts e ficam de fora da comparação.
 */

const raiz = path.resolve(__dirname, "../..");

const VALOR =
  /^export\s+(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm;
const LISTA = /^export\s*\{([^}]*)\}/gm;
const PADRAO = /^export\s+default\b/m;
const REEXPORTA_TUDO = /^export\s*\*(?:\s+as\s+([A-Za-z_$][\w$]*))?\s+from\s+["']([^"']+)["']/gm;

function semComentarios(codigo: string): string {
  return codigo.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** Os valores que o módulo exporta; "default" e "*:<módulo>" entram como nomes próprios. */
function valoresExportados(texto: string): string[] {
  const codigo = semComentarios(texto);
  const nomes = new Set<string>();
  for (const m of codigo.matchAll(VALOR)) nomes.add(m[1]);
  for (const m of codigo.matchAll(LISTA)) {
    for (const item of m[1].split(",")) {
      const limpo = item.trim();
      if (!limpo || /^type\s/.test(limpo)) continue;
      const nome = limpo
        .split(/\s+as\s+/)
        .pop()
        ?.replace(/["']/g, "");
      if (nome) nomes.add(nome);
    }
  }
  if (PADRAO.test(codigo)) nomes.add("default");
  for (const m of codigo.matchAll(REEXPORTA_TUDO)) nomes.add(m[1] ?? `*:${m[2]}`);
  return [...nomes].sort();
}

function declaracoes(pasta: string): string[] {
  const saida: string[] = [];
  for (const e of readdirSync(path.join(raiz, pasta), { withFileTypes: true })) {
    const rel = `${pasta}/${e.name}`;
    if (e.isDirectory()) saida.push(...declaracoes(rel));
    else if (e.name.endsWith(".d.mts")) saida.push(rel);
  }
  return saida;
}

const pares = ["scripts", "src", "tests"]
  .flatMap(declaracoes)
  .map((d) => ({ declaracao: d, roteiro: d.replace(/\.d\.mts$/, ".mjs") }));

describe("o .mjs e o .d.mts dele declaram os mesmos valores exportados", () => {
  it("acha pares para conferir", () => {
    expect(pares.length).toBeGreaterThan(0);
  });

  it.each(pares)("$roteiro", ({ declaracao, roteiro }) => {
    expect(existsSync(path.join(raiz, roteiro)), `${declaracao} sem o .mjs ao lado`).toBe(true);
    const doRoteiro = valoresExportados(readFileSync(path.join(raiz, roteiro), "utf8"));
    const daDeclaracao = valoresExportados(readFileSync(path.join(raiz, declaracao), "utf8"));
    expect(doRoteiro).toEqual(daDeclaracao);
  });

  describe("a leitura dos exports em si", () => {
    it("pega function, async function, const, class e a lista com 'as'; ignora tipo", () => {
      const codigo = [
        "export function a() {}",
        "export async function b() {}",
        "export const c = 1;",
        "export var v = 2;",
        "export class D {}",
        "export { e, f as g };",
        "export type T = string;",
        "export interface I {}",
        "function interna() {}",
      ].join("\n");
      expect(valoresExportados(codigo)).toEqual(["D", "a", "b", "c", "e", "g", "v"]);
    });

    it("conta o export default e o reexport, e ignora tipo inline e comentário", () => {
      const codigo = [
        "/* export function antigo() {} */",
        "// export const velho = 1;",
        "export default function () {}",
        'export * from "./x.mjs";',
        'export * as ns from "./y.mjs";',
        "export { type Foo, bar };",
      ].join("\n");
      expect(valoresExportados(codigo)).toEqual(["*:./x.mjs", "bar", "default", "ns"]);
    });
  });
});
