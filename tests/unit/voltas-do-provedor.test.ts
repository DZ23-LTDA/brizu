import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * O provedor de pagamento devolve a pessoa a um endereço do Brizu. O portal voltava para
 * /app/configuracoes, que não existe, e nada acusava. Aqui todo endereço de volta escrito em
 * src/lib/financeiro precisa ser uma rota da árvore.
 */
const arvore = readFileSync("src/routeTree.gen.ts", "utf8");
const inicio = arvore.indexOf("export interface FileRoutesByTo {");
const rotas = new Set(
  [...arvore.slice(inicio, arvore.indexOf("\n}", inicio)).matchAll(/^ {2}'([^']+)':/gm)].map(
    (m) => m[1],
  ),
);

const fontes = readdirSync("src/lib/financeiro", { recursive: true, encoding: "utf8" })
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => ({ f, texto: readFileSync(join("src/lib/financeiro", f), "utf8") }));

const CHAVE = /^ +(success_url|cancel_url|return_url|refresh_url):\s*/gm;
const voltas = fontes.flatMap(({ f, texto }) =>
  [...texto.matchAll(CHAVE)].map((m) => {
    const resto = texto.slice(m.index + m[0].length);
    // pelo painel, a volta passa por linkParaATelaDaLoja, com o nome da tela
    const tela = /^\s*`\$\{\w+\}\$\{linkParaATelaDaLoja\(\s*shopId,\s*"([^?"]+)/.exec(resto)?.[1];
    const direto = /^\s*`\$\{\w+\}(\/[^?`#]*)/.exec(resto)?.[1];
    return { f, chave: m[1], caminho: tela ? `/admin/${tela}` : (direto ?? null), resto };
  }),
);

describe("endereços de volta do provedor de pagamento", () => {
  it("a leitura da árvore e das fontes achou o que precisa conferir", () => {
    expect(rotas.has("/admin/assinaturas")).toBe(true);
    expect(rotas.has("/app/configuracoes")).toBe(false);
    expect(voltas.length).toBeGreaterThanOrEqual(7);
  });

  it.each(voltas)("$chave de $f leva a uma rota que existe: $caminho", ({ caminho, resto }) => {
    expect(caminho, `endereço que este teste não sabe ler: ${resto.slice(0, 60)}`).not.toBeNull();
    expect([...rotas]).toContain(caminho);
  });

  it("o portal do cartão e das faturas volta para Minha Assinatura", () => {
    const doPortal = voltas.filter((v) => v.f === "billing.server.ts");
    expect(doPortal.map((v) => v.caminho)).toEqual(["/admin/assinaturas"]);
  });
});
