import { describe, expect, it } from "vitest";

import {
  chamadasComCss,
  folhasDoPacote,
  semCssNasDependencias,
  semCssNoImportDinamico,
} from "../../scripts/vite/sem-css-no-import-dinamico";

/**
 * O CSS já vem no HTML; o import dinâmico não pode pedir a folha de novo. O plugin
 * tira os índices de .css de cada __vite__mapDeps([...]) do pedaço pronto, sem
 * mexer na lista de arquivos nem na pré-carga dos .js, e falha o build se não
 * reconhecer o formato.
 */
const cabeca = (arquivos: string[]) =>
  `const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=${JSON.stringify(arquivos)})))=>i.map(i=>d[i]);\n`;

const ARQUIVOS = ["assets/a.js", "assets/b.js", "assets/index-X.css", "assets/c.js"];
const DUAS_FOLHAS = ["assets/a.js", "assets/um.css", "assets/b.js", "assets/dois.css"];

describe("sem .css nas dependências dos imports dinâmicos", () => {
  it("tira só o índice do .css e mantém os .js na mesma ordem", () => {
    const codigo = `${cabeca(ARQUIVOS)}var x=()=>p(()=>import("./a.js"),__vite__mapDeps([0,1,2,3]));`;
    const { codigo: novo, tirados } = semCssNasDependencias(codigo, "x.js");
    expect(tirados).toBe(1);
    expect(novo).toContain("__vite__mapDeps([0,1,3  ])");
    // a lista de arquivos não muda: os índices dos .js continuam valendo
    expect(novo).toContain(JSON.stringify(ARQUIVOS));
    expect(chamadasComCss(novo, "x.js")).toEqual([]);
  });

  it("várias chamadas e várias folhas: sai todo índice de .css, e só eles", () => {
    const codigo = `${cabeca(DUAS_FOLHAS)}a(__vite__mapDeps([1]));b(__vite__mapDeps([0,1,2,3]));c(__vite__mapDeps([3,0]));d(__vite__mapDeps([0,2]))`;
    const { codigo: novo, tirados } = semCssNasDependencias(codigo);
    expect(tirados).toBe(4);
    expect(novo).toContain("a(__vite__mapDeps([ ]))");
    expect(novo).toContain("b(__vite__mapDeps([0,2    ]))");
    expect(novo).toContain("c(__vite__mapDeps([0  ]))");
    // a chamada que não pedia folha não muda
    expect(novo).toContain("d(__vite__mapDeps([0,2]))");
  });

  it("o texto fica do mesmo tamanho (mapas de código e posições seguem valendo)", () => {
    const codigo = `${cabeca(ARQUIVOS)}a(__vite__mapDeps([2]));b(__vite__mapDeps([0,2,1]));c(__vite__mapDeps([10,2]))`;
    const { codigo: novo, tirados } = semCssNasDependencias(codigo);
    expect(tirados).toBe(3);
    expect(novo).toHaveLength(codigo.length);
    // 10 não é o índice 2 nem o contém
    expect(novo).toContain("c(__vite__mapDeps([10  ]))");
  });

  it("o resultado continua sendo JavaScript que devolve só os .js", () => {
    const codigo = `${cabeca(ARQUIVOS)}return __vite__mapDeps([0,1,2,3]);`;
    const { codigo: novo } = semCssNasDependencias(codigo);
    expect(new Function(novo)()).toEqual(["assets/a.js", "assets/b.js", "assets/c.js"]);
  });

  it("lista quebrada em linhas e chamada com espaços: lê do mesmo jeito", () => {
    const codigo = `const __vite__mapDeps = (i, m = __vite__mapDeps, d = (m.f || (m.f = [
  "assets/a.js",
  "assets/index-X.css"
]))) => i.map((i) => d[i]);
x(__vite__mapDeps( [ 0, 1 ] ));`;
    const { codigo: novo, tirados } = semCssNasDependencias(codigo, "solto.js");
    expect(tirados).toBe(1);
    expect(novo).toHaveLength(codigo.length);
    expect(chamadasComCss(novo, "solto.js")).toEqual([]);
    expect(new Function(`${novo.replace("x(", "return (")}`)()).toEqual(["assets/a.js"]);
  });

  it("chamada em várias linhas: o texto mantém o tamanho e o número de linhas", () => {
    const codigo = `${cabeca(ARQUIVOS)}x(__vite__mapDeps([\n0,\n2,\n3\n]));\nfim();`;
    const { codigo: novo, tirados } = semCssNasDependencias(codigo);
    expect(tirados).toBe(1);
    expect(novo).toHaveLength(codigo.length);
    expect(novo.split("\n")).toHaveLength(codigo.split("\n").length);
    expect(novo.endsWith("\nfim();")).toBe(true);
    expect(chamadasComCss(novo)).toEqual([]);
  });

  it("um nome parecido ou o nome solto num texto não são a função do Vite", () => {
    // só cita o nome (mensagem, texto): nada a corrigir, nada a falhar
    const soCita = 'console.log("__vite__mapDeps falhou");';
    expect(semCssNasDependencias(soCita)).toEqual({ codigo: soCita, tirados: 0 });
    // outro identificador que termina igual não é mexido
    const parecido = `${cabeca(ARQUIVOS)}meu__vite__mapDeps([0,2]);x(__vite__mapDeps([0,2]));`;
    const { codigo: novo, tirados } = semCssNasDependencias(parecido);
    expect(tirados).toBe(1);
    expect(novo).toContain("meu__vite__mapDeps([0,2]);");
    expect(novo).toContain("x(__vite__mapDeps([0  ]));");
  });

  it("com mais de uma folha de estilo no pacote, o build falha (a premissa caiu)", () => {
    const plugin = semCssNoImportDinamico();
    const pacote = {
      "a.js": { type: "chunk", code: "export const a=1;" },
      "assets/index-X.css": { type: "asset" },
      "assets/rota-Y.css": { type: "asset" },
    };
    expect(folhasDoPacote(pacote)).toEqual(["assets/index-X.css", "assets/rota-Y.css"]);
    expect(() => plugin.generateBundle.handler({}, pacote)).toThrow(/2 folhas de estilo/);
  });

  it("espaço entre o nome e o parêntese: corrige igual, e formato estranho ainda falha", () => {
    const codigo = `${cabeca(ARQUIVOS)}x(__vite__mapDeps ([0,2]));`;
    const { codigo: novo, tirados } = semCssNasDependencias(codigo);
    expect(tirados).toBe(1);
    expect(novo).toContain("__vite__mapDeps ([0  ])");
    expect(() =>
      semCssNasDependencias(`${cabeca(ARQUIVOS)}x(__vite__mapDeps (lista));`, "e.js"),
    ).toThrow(/e\.js: 1 chamada/);
  });

  it("rodar duas vezes dá o mesmo texto", () => {
    const codigo = `${cabeca(DUAS_FOLHAS)}a(__vite__mapDeps([0,1,2,3]));b(__vite__mapDeps([3]))`;
    const uma = semCssNasDependencias(codigo);
    const duas = semCssNasDependencias(uma.codigo);
    expect(duas).toEqual({ codigo: uma.codigo, tirados: 0 });
  });

  it("pedaço sem pré-carga, ou sem .css na lista, não muda nem um byte", () => {
    const semPrecarga = "export const a=1;";
    expect(semCssNasDependencias(semPrecarga)).toEqual({ codigo: semPrecarga, tirados: 0 });
    const semCss = `${cabeca(["assets/a.js", "assets/b.js"])}x(__vite__mapDeps([0,1]));`;
    expect(semCssNasDependencias(semCss)).toEqual({ codigo: semCss, tirados: 0 });
    expect(chamadasComCss(semCss)).toEqual([]);
  });

  it("formato desconhecido FALHA, dizendo o pedaço e o que era esperado", () => {
    // usa a pré-carga, mas a lista não está no formato esperado
    expect(() => semCssNasDependencias("x(__vite__mapDeps([0]));", "novo.js")).toThrow(
      /novo\.js: usa __vite__mapDeps, mas a lista de dependências não foi achada \(esperado: uma lista/,
    );
    // chamada que não é um vetor de números
    expect(() =>
      semCssNasDependencias(`${cabeca(ARQUIVOS)}x(__vite__mapDeps(lista));`, "outro.js"),
    ).toThrow(/outro\.js: 1 chamada\(s\) __vite__mapDeps\(\.\.\.\) em formato desconhecido/);
    // lista que não é vetor de textos (URL montada em tempo de execução)
    expect(() =>
      semCssNasDependencias(
        'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=[base+"a.css"])))=>i.map(i=>d[i]);x(__vite__mapDeps([0]));',
        "urls.js",
      ),
    ).toThrow(/urls\.js: a lista de dependências não é um vetor de textos/);
    // o conferidor falha do mesmo jeito: formato novo não passa calado
    expect(() => chamadasComCss(`${cabeca(ARQUIVOS)}x(__vite__mapDeps(lista));`, "c.js")).toThrow(
      /c\.js: 1 chamada/,
    );
  });

  it("o conferidor aponta a chamada que ainda pede folha", () => {
    const codigo = `${cabeca(ARQUIVOS)}x(__vite__mapDeps([0,2]));`;
    expect(chamadasComCss(codigo, "a.js")).toEqual(["a.js: assets/index-X.css"]);
  });

  it("o plugin age só no build do navegador, depois do Vite, e só em pedaços de código", () => {
    const plugin = semCssNoImportDinamico();
    expect(plugin.applyToEnvironment({ name: "client" })).toBe(true);
    expect(plugin.applyToEnvironment({ name: "ssr" })).toBe(false);
    expect(plugin.generateBundle.order).toBe("post");
    const pacote = {
      "a.js": { type: "chunk", code: `${cabeca(ARQUIVOS)}x(__vite__mapDeps([0,2]));` },
      "b.js": { type: "chunk", code: "export const b=2;" },
      "index-X.css": { type: "asset" },
    };
    plugin.generateBundle.handler({}, pacote);
    expect(pacote["a.js"].code).toContain("__vite__mapDeps([0  ])");
    expect(pacote["b.js"].code).toBe("export const b=2;");
  });

  it("um pedaço em formato desconhecido derruba o build inteiro", () => {
    const plugin = semCssNoImportDinamico();
    const pacote = {
      "bom.js": { type: "chunk", code: `${cabeca(ARQUIVOS)}x(__vite__mapDeps([0,2]));` },
      "estranho.js": { type: "chunk", code: `${cabeca(ARQUIVOS)}x(__vite__mapDeps(y));` },
    };
    expect(() => plugin.generateBundle.handler({}, pacote)).toThrow(/estranho\.js/);
  });
});
