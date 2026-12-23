import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Nenhuma tela usa o `confirm()` do navegador: ele não tem o visual do app, não diz o que vai acontecer
 * nem de quem, e não mostra o erro da ação. A confirmação é o ConfirmarAcao (src/components/ui).
 *
 * EXCEÇÕES: três telas que outra sessão ainda vai trocar. Cada uma sai desta lista quando trocar; a lista
 * não pode crescer, e o teste falha se um arquivo da lista já não tiver o confirm (para ela encolher).
 */
const EXCECOES = [
  "src/routes/_authenticated/admin/acessos.tsx",
  "src/routes/_authenticated/admin/profissionais.tsx",
  "src/routes/_authenticated/admin/servicos.tsx",
];

const raiz = path.resolve(__dirname, "../..");

// `confirm(` solto, `window.confirm(` (ou globalThis, self, top) e `window["confirm"](`; não casa confirmar(, onConfirm(, .confirm de outro objeto
const CONFIRM_DO_NAVEGADOR =
  /(?<![\w$.])(?:(?:window|globalThis|self|top)\.)?confirm\s*\(|\[\s*["'`]confirm["'`]\s*\]\s*\(/;

function semComentarios(codigo: string): string {
  return codigo.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

function usaConfirmDoNavegador(codigo: string): boolean {
  return CONFIRM_DO_NAVEGADOR.test(semComentarios(codigo));
}

function arquivosDe(pasta: string, saida: string[] = []): string[] {
  for (const e of readdirSync(path.join(raiz, pasta), { withFileTypes: true })) {
    const rel = `${pasta}/${e.name}`;
    if (e.isDirectory()) arquivosDe(rel, saida);
    else if (/\.(ts|tsx)$/.test(e.name)) saida.push(rel);
  }
  return saida;
}

describe("nenhuma tela usa o confirm() do navegador", () => {
  const comConfirm = arquivosDe("src").filter((arq) =>
    usaConfirmDoNavegador(readFileSync(path.join(raiz, arq), "utf8")),
  );

  it("fora da lista de exceções, nenhum arquivo do src usa confirm()", () => {
    expect(comConfirm.filter((a) => !EXCECOES.includes(a))).toEqual([]);
  });

  it("a lista de exceções só tem arquivos que ainda usam confirm() (ao trocar, tire da lista)", () => {
    expect(EXCECOES.filter((a) => !comConfirm.includes(a))).toEqual([]);
  });

  describe("a detecção em si", () => {
    it("pega confirm( solto e window.confirm(", () => {
      expect(usaConfirmDoNavegador('if (!confirm("Apagar?")) return;')).toBe(true);
      expect(usaConfirmDoNavegador('if (window.confirm("Apagar?")) apagar();')).toBe(true);
      expect(usaConfirmDoNavegador('globalThis.confirm ("x")')).toBe(true);
      expect(usaConfirmDoNavegador('self.confirm("x")')).toBe(true);
      expect(usaConfirmDoNavegador('window["confirm"]("x")')).toBe(true);
    });

    it("não pega outros nomes nem comentário", () => {
      expect(usaConfirmDoNavegador("confirmar(x); onConfirm(y); usuario.confirm(z);")).toBe(false);
      expect(usaConfirmDoNavegador("// antes era confirm('x')\nconst a = 1;")).toBe(false);
      expect(usaConfirmDoNavegador("/* confirm('x') */ const a = 1;")).toBe(false);
    });
  });
});
