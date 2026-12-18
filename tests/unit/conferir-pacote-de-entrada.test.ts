import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// marcas de scripts/conferir-pacote-de-entrada.mjs (texto que só existe naquele módulo)
const MARCAS = ["Abrindo seu horário", "Dados isolados por empresa", "data-sonner-toaster"];
const todasAsMarcas = MARCAS.map((m, i) => `const m${i}="${m}";`).join("");

// o formato do manifesto do TanStack Start: uma função exportada com as rotas; a raiz
// lista o script de módulo em attrs.src (outra rota com script vem antes, de propósito)
const manifesto = (raiz: string) =>
  `var tsrStartManifest = () => ({ routes: { "/outra": { scripts: [{ attrs: { type: "module", src: "/assets/outra-1.js" } }] }, __root__: ${raiz} } });\nexport { tsrStartManifest };`;
const MANIFESTO = manifesto(
  '{ preloads: ["/assets/index-X.js"], scripts: [{ attrs: { type: "module", async: true, src: "/assets/index-X.js" } }] }',
);

let pasta = "";

/** Um build de mentira: manifesto do servidor e pedaços em public/assets. */
function montarBuild(pedacos: Record<string, string>, manifesto: string | null = MANIFESTO) {
  pasta = mkdtempSync(join(tmpdir(), "pacote-de-entrada-"));
  mkdirSync(join(pasta, "server"), { recursive: true });
  mkdirSync(join(pasta, "public", "assets"), { recursive: true });
  if (manifesto !== null)
    writeFileSync(join(pasta, "server", "_tanstack-start-manifest_v-abc.mjs"), manifesto);
  for (const [nome, codigo] of Object.entries(pedacos))
    writeFileSync(join(pasta, "public", "assets", nome), codigo);
  return pasta;
}

function rodar(build: string) {
  const r = spawnSync(process.execPath, ["scripts/conferir-pacote-de-entrada.mjs", build], {
    encoding: "utf8",
  });
  return { status: r.status, saida: r.stdout, erros: r.stderr };
}

afterEach(() => {
  if (pasta) rmSync(pasta, { recursive: true, force: true });
  pasta = "";
});

describe("conferência do pacote de entrada no build", () => {
  it("marcas só em pedaço sob demanda (import dinâmico): passa e mede o pacote da raiz", () => {
    const r = rodar(
      montarBuild({
        "index-X.js": 'import{a}from"./a-1.js";const p=()=>import("./sob-demanda-9.js");',
        "a-1.js": "export const a=1;",
        "sob-demanda-9.js": todasAsMarcas,
        // script de outra rota, listado antes da raiz no manifesto: não é a entrada
        "outra-1.js": todasAsMarcas,
      }),
    );
    expect(r.erros).toBe("");
    expect(r.status).toBe(0);
    expect(r.saida).toMatch(/pacote de entrada: index-X\.js \+ 1 pedaços, [\d.]+ KB gzip/);
  });

  it("marca na entrada ou em pedaço importado de forma estática: reprova, apontando o módulo", () => {
    const r = rodar(
      montarBuild({
        "index-X.js": `import"./b-2.js";const t="${MARCAS[0]}";`,
        "b-2.js": 'import"./rodape-5.js";',
        "rodape-5.js": `const e="${MARCAS[1]}";`,
        "sob-demanda-9.js": todasAsMarcas,
      }),
    );
    expect(r.status).toBe(1);
    expect(r.erros).toContain("/horario");
    expect(r.erros).toContain("rodape-5.js");
  });

  it("marca com acento escapado pelo minificador também é achada", () => {
    const r = rodar(
      montarBuild({
        "index-X.js": 'const t="Abrindo seu hor\\u00e1rio";',
        "sob-demanda-9.js": todasAsMarcas,
      }),
    );
    expect(r.status).toBe(1);
    expect(r.erros).toContain("/horario");
  });

  it("marca que sumiu do build inteiro: reprova (a conferência não passa calada)", () => {
    const r = rodar(
      montarBuild({
        "index-X.js": "export const a=1;",
        "sob-demanda-9.js": `const m="${MARCAS[0]}";`,
      }),
    );
    expect(r.status).toBe(1);
    expect(r.erros).toContain("não está em pedaço nenhum do build");
  });

  it("script clássico na raiz antes do módulo: a entrada é o módulo", () => {
    const r = rodar(
      montarBuild(
        {
          "classico-0.js": todasAsMarcas,
          "index-X.js": "export const a=1;",
          "sob-demanda-9.js": todasAsMarcas,
        },
        manifesto(
          '{ scripts: [{ attrs: { src: "/assets/classico-0.js" } }, { attrs: { type: "module", src: "/assets/index-X.js" } }] }',
        ),
      ),
    );
    expect(r.erros).toBe("");
    expect(r.saida).toContain("index-X.js");
  });

  it("raiz sem script de módulo: falha em vez de medir o script de outra rota", () => {
    const r = rodar(montarBuild({ "outra-1.js": todasAsMarcas }, manifesto("{ preloads: [] }")));
    const soClassico = rodar(
      montarBuild(
        { "classico-0.js": "", "sob-demanda-9.js": todasAsMarcas },
        manifesto('{ scripts: [{ attrs: { src: "/assets/classico-0.js" } }] }'),
      ),
    );
    expect(soClassico.status).not.toBe(0);
    expect(r.status).not.toBe(0);
    expect(r.erros).toContain("script de módulo da rota raiz não encontrado");
  });

  it("sem manifesto ou sem build: falha com erro claro, nunca passa calado", () => {
    expect(rodar(montarBuild({}, null)).status).not.toBe(0);
    const semBuild = rodar(join(tmpdir(), "build-que-nao-existe-e2e"));
    expect(semBuild.status).toBe(1);
    expect(semBuild.erros).toContain("build não encontrado");
  });
});
