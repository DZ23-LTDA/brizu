import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Todo diálogo, alerta e folha do produto passa pelos três componentes de base
 * (ui/dialog, ui/alert-dialog e ui/sheet), que devolvem o foco a quem abriu
 * (src/lib/comum/devolver-foco.ts). Um Radix de diálogo importado direto numa tela
 * escaparia dessa regra e o foco voltaria a cair no início da página.
 */

const RAIZ = join(__dirname, "../..");
const SRC = join(RAIZ, "src");

/** Os únicos arquivos que podem importar o Radix de diálogo. */
const PERMITIDOS = new Set(
  ["dialog", "alert-dialog", "sheet"].map((nome) => join("src", "components", "ui", `${nome}.tsx`)),
);
/** command.tsx só importa um TIPO (as props do Dialog); nenhum componente. */
const SO_TIPO = join("src", "components", "ui", "command.tsx");

const RADIX_DE_DIALOGO = /["']@radix-ui\/react-(dialog|alert-dialog)["']/;

function arquivos(pasta: string): string[] {
  return readdirSync(pasta).flatMap((nome) => {
    const caminho = join(pasta, nome);
    if (statSync(caminho).isDirectory()) return arquivos(caminho);
    return /\.(tsx?|jsx?|mjs)$/.test(nome) ? [caminho] : [];
  });
}

/** Arquivos (relativos à raiz) cujo texto importa o Radix de diálogo, fora do permitido. */
export function infratores(lista: Array<{ caminho: string; texto: string }>): string[] {
  return lista
    .filter(({ caminho }) => !PERMITIDOS.has(caminho))
    .filter(({ caminho, texto }) => {
      if (!RADIX_DE_DIALOGO.test(texto)) return false;
      if (caminho === SO_TIPO) {
        // import type { ... } ou import { type X }: nada de componente
        const importacoes = texto.match(/import[^;]*react-dialog["'];?/g) ?? [];
        return importacoes.some(
          (i) => !/^import\s+type\b/.test(i) && !/\{\s*type\s+\w+\s*\}/.test(i),
        );
      }
      return true;
    })
    .map(({ caminho }) => caminho);
}

describe("diálogos só pelos componentes de base", () => {
  const lista = arquivos(SRC).map((arquivo) => ({
    caminho: relative(RAIZ, arquivo),
    texto: readFileSync(arquivo, "utf8"),
  }));

  it("nenhum arquivo do src importa o Radix de diálogo fora dos três componentes", () => {
    expect(infratores(lista)).toEqual([]);
  });

  it("os três componentes de base usam o auxiliar de foco", () => {
    for (const caminho of PERMITIDOS) {
      const texto = lista.find((a) => a.caminho === caminho)?.texto ?? "";
      expect(texto, `${caminho} deixou de usar useDevolverFoco`).toContain("useDevolverFoco(");
    }
  });

  it("a guarda enxerga o defeito: uma tela com Radix direto reprova", () => {
    const tela = {
      caminho: join("src", "routes", "tela.tsx"),
      texto: 'import * as D from "@radix-ui/react-dialog";',
    };
    expect(infratores([...lista, tela])).toEqual([tela.caminho]);
    const alerta = {
      caminho: join("src", "components", "x.tsx"),
      texto: "import { Root } from '@radix-ui/react-alert-dialog';",
    };
    expect(infratores([alerta])).toEqual([alerta.caminho]);
  });

  it("command.tsx continua só com import de tipo", () => {
    const texto = lista.find((a) => a.caminho === SO_TIPO)?.texto ?? "";
    expect(texto).toMatch(/\{\s*type\s+DialogProps\s*\}\s*from\s*"@radix-ui\/react-dialog"/);
    const comComponente = {
      caminho: SO_TIPO,
      texto: 'import { Root } from "@radix-ui/react-dialog";',
    };
    expect(infratores([comComponente])).toEqual([SO_TIPO]);
  });
});
