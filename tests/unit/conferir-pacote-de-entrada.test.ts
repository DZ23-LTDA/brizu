import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { conferir } from "../../scripts/conferir-pacote-de-entrada.mjs";

const executar = promisify(execFile);

// marcas de scripts/conferir-pacote-de-entrada.mjs (texto que só existe naquele módulo)
const SUPABASE_JS = "supabase-js: Supabase Client is configured with the accessToken option";
const MARCAS = [
  "Abrindo seu horário",
  "Dados isolados por empresa",
  "data-sonner-toaster",
  SUPABASE_JS,
];
const todasAsMarcas = MARCAS.map((m, i) => `const m${i}="${m}";`).join("");

// o formato do manifesto do TanStack Start: uma função exportada com as rotas; a raiz
// lista o script de módulo em attrs.src (outra rota com script vem antes, de propósito);
// o /agendar (ROTAS_LEVES) pré-carrega o pedaço dele
const AGENDAR = '"/agendar/$shopSlug": { preloads: ["/assets/agendar-7.js"] }';
const manifesto = (raiz: string, agendar = AGENDAR) =>
  `var tsrStartManifest = () => ({ routes: { "/outra": { scripts: [{ attrs: { type: "module", src: "/assets/outra-1.js" } }] }, ${agendar ? `${agendar}, ` : ""}__root__: ${raiz} } });\nexport { tsrStartManifest };`;
const MANIFESTO = manifesto(
  '{ preloads: ["/assets/index-X.js"], scripts: [{ attrs: { type: "module", async: true, src: "/assets/index-X.js" } }] }',
);

// todas as pastas de mentira do teste em curso (um caso monta mais de uma)
const pastas: string[] = [];

/** Um build de mentira: manifesto do servidor e pedaços em public/assets. */
function montarBuild(pedacos: Record<string, string>, manifesto: string | null = MANIFESTO) {
  const pasta = mkdtempSync(join(tmpdir(), "pacote-de-entrada-"));
  pastas.push(pasta);
  mkdirSync(join(pasta, "server"), { recursive: true });
  mkdirSync(join(pasta, "public", "assets"), { recursive: true });
  if (manifesto !== null)
    writeFileSync(join(pasta, "server", "_tanstack-start-manifest_v-abc.mjs"), manifesto);
  // o pedaço do /agendar existe em todo build de mentira (cada teste pode trocá-lo)
  for (const [nome, codigo] of Object.entries({ "agendar-7.js": "export const r=1;", ...pedacos }))
    writeFileSync(join(pasta, "public", "assets", nome), codigo);
  return pasta;
}

/** A conferência no mesmo processo (sem subir um node por caso): o que ela devolve, em texto. */
async function rodar(build: string) {
  const r = await conferir(build);
  return { ...r, erros: r.problemas.join("\n") };
}

/** O roteiro como o CI o chama (node scripts/conferir-pacote-de-entrada.mjs <build>): código e mensagens. */
async function rodarComoOCI(build: string) {
  try {
    const r = await executar(process.execPath, ["scripts/conferir-pacote-de-entrada.mjs", build]);
    return { status: 0, saida: r.stdout, erros: r.stderr };
  } catch (e) {
    const f = e as { code?: number; stdout?: string; stderr?: string };
    return { status: f.code ?? -1, saida: f.stdout ?? "", erros: f.stderr ?? "" };
  }
}

afterEach(() => {
  for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true });
});

describe("conferência do pacote de entrada no build", () => {
  it("marcas só em pedaço sob demanda (import dinâmico): passa e mede o pacote da raiz", async () => {
    const r = await rodar(
      montarBuild({
        "index-X.js": 'import{a}from"./a-1.js";const p=()=>import("./sob-demanda-9.js");',
        "a-1.js": "export const a=1;",
        "sob-demanda-9.js": todasAsMarcas,
        // script de outra rota, listado antes da raiz no manifesto: não é a entrada
        "outra-1.js": todasAsMarcas,
      }),
    );
    expect(r.problemas).toEqual([]);
    expect(r.entrada).toBe("index-X.js");
    expect(r.pedacos).toBe(2);
    expect(r.kbComprimidos).toBeGreaterThan(0);
  });

  it("marca na entrada ou em pedaço importado de forma estática: reprova, apontando o módulo", async () => {
    const r = await rodar(
      montarBuild({
        "index-X.js": `import"./b-2.js";const t="${MARCAS[0]}";`,
        "b-2.js": 'import"./rodape-5.js";',
        "rodape-5.js": `const e="${MARCAS[1]}";`,
        "sob-demanda-9.js": todasAsMarcas,
      }),
    );
    expect(r.erros).toContain("/horario");
    expect(r.erros).toContain("rodape-5.js");
  });

  it("marca com acento escapado pelo minificador também é achada", async () => {
    const r = await rodar(
      montarBuild({
        "index-X.js": 'const t="Abrindo seu hor\\u00e1rio";',
        "sob-demanda-9.js": todasAsMarcas,
      }),
    );
    expect(r.erros).toContain("/horario");
  });

  it("marca que sumiu do build inteiro: reprova (a conferência não passa calada)", async () => {
    const r = await rodar(
      montarBuild({
        "index-X.js": "export const a=1;",
        "sob-demanda-9.js": `const m="${MARCAS[0]}";`,
      }),
    );
    expect(r.erros).toContain("não está em pedaço nenhum do build");
  });

  it("script clássico na raiz antes do módulo: a entrada é o módulo", async () => {
    const r = await rodar(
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
    expect(r.problemas).toEqual([]);
    expect(r.entrada).toBe("index-X.js");
  });

  it("raiz sem script de módulo: falha em vez de medir o script de outra rota", async () => {
    const semScripts = montarBuild({ "outra-1.js": todasAsMarcas }, manifesto("{ preloads: [] }"));
    await expect(conferir(semScripts)).rejects.toThrow(
      "script de módulo da rota raiz não encontrado",
    );
    const soClassico = montarBuild(
      { "classico-0.js": "", "sob-demanda-9.js": todasAsMarcas },
      manifesto('{ scripts: [{ attrs: { src: "/assets/classico-0.js" } }] }'),
    );
    await expect(conferir(soClassico)).rejects.toThrow(
      "script de módulo da rota raiz não encontrado",
    );
  });

  it("supabase-js na carga inicial do /agendar (import estático): reprova, apontando a rota", async () => {
    const r = await rodar(
      montarBuild({
        "index-X.js": "export const a=1;",
        "agendar-7.js": 'import{n as de}from"./client-3.js";',
        "client-3.js": `const e="${SUPABASE_JS}";`,
        "sob-demanda-9.js": todasAsMarcas,
      }),
    );
    expect(r.erros).toContain("voltou à carga inicial de /agendar/$shopSlug (em client-3.js)");
  });

  it("supabase-js só por import dinâmico no /agendar: passa", async () => {
    const r = await rodar(
      montarBuild({
        "index-X.js": "export const a=1;",
        "agendar-7.js": 'const c=()=>import("./client-3.js");',
        "client-3.js": `const e="${SUPABASE_JS}";`,
        "sob-demanda-9.js": todasAsMarcas,
      }),
    );
    expect(r.problemas).toEqual([]);
  });

  it("/agendar sumido do manifesto: reprova (a conferência da rota não passa calada)", async () => {
    const r = await rodar(
      montarBuild(
        { "index-X.js": "export const a=1;", "sob-demanda-9.js": todasAsMarcas },
        manifesto(
          '{ preloads: ["/assets/index-X.js"], scripts: [{ attrs: { type: "module", src: "/assets/index-X.js" } }] }',
          "",
        ),
      ),
    );
    expect(r.erros).toContain("rota /agendar/$shopSlug sem pedaços pré-carregados");
  });

  it("sem manifesto: falha com erro claro, nunca passa calado", async () => {
    await expect(conferir(montarBuild({}, null))).rejects.toThrow(
      "manifesto do TanStack Start não encontrado",
    );
  });

  // O roteiro como o CI o chama (ci.yml): o único caso que sobe um node de verdade, e os dois juntos,
  // em paralelo, para custar um só. Prova o código de saída, a linha de resumo e o ::error::.
  it("pelo comando, como no CI: reprova com código 1 e ::error::; build ausente avisa e sai com 1", async () => {
    const [reprovado, semBuild] = await Promise.all([
      rodarComoOCI(
        montarBuild({
          "index-X.js": `import"./b-2.js";const t="${MARCAS[0]}";`,
          "b-2.js": "export const b=1;",
          "sob-demanda-9.js": todasAsMarcas,
        }),
      ),
      rodarComoOCI(join(tmpdir(), "build-que-nao-existe-e2e")),
    ]);
    expect(reprovado.status).toBe(1);
    expect(reprovado.saida).toMatch(/pacote de entrada: index-X\.js \+ 1 pedaços, [\d.]+ KB gzip/);
    expect(reprovado.erros).toContain("::error::");
    expect(reprovado.erros).toContain("/horario");
    expect(semBuild.status).toBe(1);
    expect(semBuild.erros).toContain("::error::build não encontrado");
  });
});
