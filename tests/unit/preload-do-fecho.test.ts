import { describe, expect, it } from "vitest";

import { fechoDosImports, preloadDoFechoInteiro } from "../../scripts/vite/preload-do-fecho";

/** O preload de cada rota precisa dos imports indiretos, senão eles chegam em cascata. */
const pacote = () => ({
  "rota.js": { type: "chunk", imports: ["a.js"] },
  "a.js": { type: "chunk", imports: ["b.js", "c.js"] },
  "b.js": { type: "chunk", imports: ["c.js", "rota.js"] },
  "c.js": { type: "chunk", imports: [] },
  "estilo.css": { type: "asset" },
});

describe("preload do fecho dos imports", () => {
  it("segue os imports indiretos, sem repetir nem incluir o próprio pedaço", () => {
    expect(fechoDosImports(pacote(), "rota.js")).toEqual(["a.js", "b.js", "c.js"]);
    expect(fechoDosImports(pacote(), "c.js")).toEqual([]);
  });

  it("no build do navegador, cada pedaço passa a declarar o fecho inteiro", () => {
    const plugin = preloadDoFechoInteiro();
    const bundle = pacote();
    plugin.generateBundle.handler({}, bundle);
    expect(bundle["rota.js"].imports).toEqual(["a.js", "b.js", "c.js"]);
    expect(plugin.applyToEnvironment({ name: "client" })).toBe(true);
    expect(plugin.applyToEnvironment({ name: "ssr" })).toBe(false);
  });
});
