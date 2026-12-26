import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * As capturas da homologação sobem num artefato que qualquer conta do GitHub
 * baixa (repositório público). A checagem do executor lê o texto da tela, não os
 * pixels; a garantia de fundo é que o job não tem segredo nenhum para mostrar:
 * só o código público, a fixture sintética e o Supabase local descartável do
 * runner. Esta trava impede que alguém ligue um segredo do repositório ao job
 * (ou à ação composta que ele usa) sem rever essa premissa.
 */
const raiz = process.cwd();
const WORKFLOW = ".github/workflows/homologacao-capturas.yml";

function ler(caminho: string): string {
  return readFileSync(join(raiz, caminho), "utf8");
}

function acoesLocais(texto: string): string[] {
  return [...texto.matchAll(/uses:\s*\.\/(\.github\/actions\/[\w-]+)/g)].map((m) => m[1]!);
}

/** O arquivo da ação (action.yml ou action.yaml). */
function arquivoDaAcao(acao: string): string {
  const yml = `${acao}/action.yml`;
  return existsSync(join(raiz, yml)) ? yml : `${acao}/action.yaml`;
}

/** As ações locais usadas pelo workflow e, em cadeia, pelas próprias ações. */
function todasAsAcoes(texto: string): string[] {
  const vistas = new Set<string>();
  const fila = acoesLocais(texto);
  while (fila.length > 0) {
    const acao = fila.shift()!;
    if (vistas.has(acao)) continue;
    vistas.add(acao);
    fila.push(...acoesLocais(ler(arquivoDaAcao(acao))));
  }
  return [...vistas];
}

describe("capturas da homologação: job sem segredo", () => {
  const workflow = ler(WORKFLOW);

  it("o workflow não usa segredo do repositório e só lê o conteúdo", () => {
    expect(workflow).not.toMatch(/secrets\s*\./);
    expect(workflow).not.toMatch(/secrets\s*:\s*inherit/);
    expect(workflow).toMatch(/permissions:\s*\n\s+contents:\s*read\s*\n/);
    expect(workflow).not.toMatch(/:\s*write\b/);
  });

  it("as ações locais que ele usa também não usam segredo", () => {
    const acoes = todasAsAcoes(workflow);
    expect(acoes.length).toBeGreaterThan(0);
    for (const acao of acoes) {
      expect(ler(arquivoDaAcao(acao)), acao).not.toMatch(/secrets\s*\./);
    }
  });
});
