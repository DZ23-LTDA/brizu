/**
 * Dimensão 6, a PROVA da cobertura do axe: a trava estática (cobertura-axe-rotas.test.ts) é só a
 * guarda rápida, porque lê o texto dos specs e não sabe se o axe de fato rodou na tela. Aqui a
 * prova vem do e2e: cada `conferirAxe` grava o caminho em que rodou (support/axe.ts) e, no fim, o
 * job `cobertura-axe-registro` do CI junta o registro dos três grupos da matriz e reprova página
 * (fora de PENDENTES e ISENTAS) que nenhuma varredura tocou.
 *
 * Fora do CI (E2E_AXE_ROTAS_DIR sem valor) a conferência dos registros não roda; as regras de
 * casamento e a ligação no CI rodam sempre.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  anonimizarCaminho,
  donaDoCaminho,
  ISENTAS,
  PENDENTES,
  rotasDoApp,
  type Rota,
} from "../support/rotas-do-app";

const PASTA = process.env.E2E_AXE_ROTAS_DIR;

/** os caminhos gravados pelas varreduras, de todos os arquivos rotas-<origem>.txt da pasta */
export function lerRegistros(pasta: string): { caminhos: string[]; arquivos: string[] } {
  const arquivos = readdirSync(pasta).filter((n) => /^rotas-[\w-]+\.txt$/.test(n));
  const caminhos = arquivos.flatMap((n) =>
    readFileSync(join(pasta, n), "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith("/")),
  );
  return { caminhos, arquivos };
}

/** páginas (fora das listas de exceção) que nenhum caminho gravado alcança */
export function paginasNaoVarridas(rotas: Rota[], caminhos: string[]): string[] {
  const tocadas = new Set<string>();
  for (const c of caminhos) {
    const dona = donaDoCaminho(rotas, c);
    if (dona) tocadas.add(dona);
  }
  const paginas = [...new Set(rotas.filter((r) => r.pagina).map((r) => r.url))].sort();
  return paginas.filter((u) => !tocadas.has(u) && !(u in PENDENTES) && !(u in ISENTAS));
}

const pastas: string[] = [];
afterEach(() => {
  for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true });
});

describe("prova da cobertura do axe em tempo de execução: as regras", () => {
  const rotas: Rota[] = [
    { url: "/planos", arquivo: "planos.tsx", pagina: true },
    { url: "/checkin/$token", arquivo: "checkin.$token.tsx", pagina: true },
    { url: "/blog", arquivo: "blog.index.tsx", pagina: true },
    { url: "/zz/$id", arquivo: "zz.$id.tsx", pagina: true },
  ];

  it("caminho concreto casa com a rota mais específica; o que não casa é ignorado", () => {
    expect(donaDoCaminho(rotas, "/checkin/abc123")).toBe("/checkin/$token");
    expect(donaDoCaminho(rotas, "/blog")).toBe("/blog");
    expect(donaDoCaminho(rotas, "/zz/meu-post")).toBe("/zz/$id");
    expect(donaDoCaminho(rotas, "/nao-existe")).toBeNull();
  });

  it("página sem nenhum caminho gravado reprova, mesmo com os outros varridos", () => {
    const sem = paginasNaoVarridas(rotas, ["/planos", "/checkin/x", "/blog"]);
    // /zz/$id não foi tocada e não está em PENDENTES: o registro a acusa
    expect(sem).toEqual(["/zz/$id"]);
    expect(paginasNaoVarridas(rotas, ["/planos", "/checkin/x", "/blog", "/zz/a"])).toEqual([]);
  });

  it("linhas REAIS do registro de uma qa/ (run 50852754570) casam com as rotas do app", () => {
    // o formato que o conferirAxe grava, copiado dos artefatos reais: pathname puro, uma linha por
    // varredura. Se o formato mudar (URL inteira, query, base), este teste reprova no PC
    const linhas = readFileSync("tests/fixtures/rotas-axe-qa-50852754570.txt", "utf8")
      .split(/\r?\n/)
      .filter(Boolean);
    expect(linhas.length).toBeGreaterThan(10);
    for (const linha of linhas) expect(linha, linha).toMatch(/^\/[^\s?#]*$/);
    const rotas = rotasDoApp();
    const sem = linhas.filter((l) => !donaDoCaminho(rotas, l));
    expect(sem, "caminho gravado que nenhuma rota do app reconhece").toEqual([]);
    expect(donaDoCaminho(rotas, "/admin/financeiro/cartoes")).toBe("/admin/financeiro/cartoes");
    expect(donaDoCaminho(rotas, "/sou-cliente/uf/df")).toBe("/sou-cliente/uf/$uf");
  });

  it("token, uuid e hash saem do caminho gravado; slug e rota ficam", () => {
    expect(anonimizarCaminho("/checkin/0123456789abcdef0123456789abcdef0123456789abcdef")).toBe(
      "/checkin/x",
    );
    expect(anonimizarCaminho("/admin/checkin-qr/550e8400-e29b-41d4-a716-446655440000")).toBe(
      "/admin/checkin-qr/x",
    );
    expect(anonimizarCaminho("/reivindicar/convite/AbC_dEf-1234567890XyZ99")).toBe(
      "/reivindicar/convite/x",
    );
    // nome de rota longo só de letras não é credencial (virava "/platform/x" e sumia do registro)
    expect(anonimizarCaminho("/platform/remocoes-do-catalogo")).toBe(
      "/platform/remocoes-do-catalogo",
    );
    // token só de letras (sem dígito) também sai: a regra é a tabela de rotas, não o formato do texto
    expect(anonimizarCaminho("/reivindicar/convite/" + "abcdefABCDEF".repeat(4))).toBe(
      "/reivindicar/convite/x",
    );
    // todo segmento fixo de rota do app sobrevive ao anonimizador
    for (const r of rotasDoApp())
      for (const s of r.url.split("/").filter((p) => p !== "" && !p.startsWith("$")))
        expect(anonimizarCaminho("/" + s), s).toBe("/" + s);
    expect(anonimizarCaminho("/ci-semente-loja-a")).toBe("/ci-semente-loja-a");
    expect(anonimizarCaminho("/agendar/barbearia-do-ze")).toBe("/agendar/barbearia-do-ze");
    // a rota continua casando com o segmento anonimizado
    expect(donaDoCaminho(rotas, anonimizarCaminho("/checkin/" + "a".repeat(40)))).toBe(
      "/checkin/$token",
    );
  });

  it("lê os arquivos por grupo, junta e ignora linha em branco e arquivo alheio", () => {
    const dir = mkdtempSync(join(tmpdir(), "axe-rotas-"));
    pastas.push(dir);
    writeFileSync(join(dir, "rotas-grupo-1.txt"), "/planos\n\n/blog\n");
    writeFileSync(join(dir, "rotas-grupo-3.txt"), "/checkin/x\r\n");
    writeFileSync(join(dir, "outro.json"), "/nao-conta\n");
    const { caminhos, arquivos } = lerRegistros(dir);
    expect(arquivos.sort()).toEqual(["rotas-grupo-1.txt", "rotas-grupo-3.txt"]);
    expect(caminhos.sort()).toEqual(["/blog", "/checkin/x", "/planos"]);
  });
});

describe("prova da cobertura do axe em tempo de execução: o CI", () => {
  const CI = readFileSync(".github/workflows/ci.yml", "utf8");
  const inicio = CI.indexOf("\n  cobertura-axe-registro:\n");
  const bloco = inicio < 0 ? "" : CI.slice(inicio + 1).split(/\n {2}[a-z][\w-]*:\n/)[0]!;

  it("o job junta o registro de TODAS as origens e roda esta prova", () => {
    expect(inicio, "job cobertura-axe-registro").toBeGreaterThan(0);
    // as três origens que rodam specs com conferirAxe: o e2e do agendamento (3 grupos), o banco
    // descartável (remoção do catálogo e plataforma) e o axe público do contraste
    expect(bloco).toMatch(/needs: \[e2e-agendamento-axe, banco-descartavel, contraste-e2e\]/);
    expect(bloco).toContain("actions/download-artifact@");
    // todas as tentativas do run, cada artefato na sua pasta, e a tentativa mais alta de cada
    // origem (rerun parcial); sem merge-multiple, que misturaria tentativas
    expect(bloco).toContain("pattern: axe-rotas-*-${{ github.run_id }}-*");
    expect(bloco).toContain("run-id: ${{ github.run_id }}");
    expect(bloco).toContain("actions: read");
    expect(bloco).not.toContain("merge-multiple");
    expect(bloco).toContain(
      'node scripts/ci/juntar-rotas-axe.mjs rotas-axe-tentativas rotas-axe "$RUN_ID" "$TENTATIVA"',
    );
    expect(bloco).toContain("E2E_AXE_ROTAS_DIR");
    expect(bloco).toContain("tests/unit/cobertura-axe-registro.test.ts");
  });

  it("o release-gate exige o job com sucesso", () => {
    const gate = CI.slice(CI.indexOf("\n  release-gate:\n"));
    expect(gate).toMatch(/needs:[\s\S]*\bcobertura-axe-registro,/);
    expect(gate).toContain("COBERTURA_AXE_RESULT: ${{ needs.cobertura-axe-registro.result }}");
    expect(gate).toContain('test "$COBERTURA_AXE_RESULT" = success');
  });

  it("o conferirAxe grava o registro FORA de test-results, que o Playwright limpa a cada rodada", () => {
    const axe = readFileSync("tests/e2e/support/axe.ts", "utf8");
    expect(axe).toContain('process.env.E2E_AXE_ROTAS_DIR ?? "axe-rotas"');
    expect(axe).toContain("registrarRota(page)");
    // o registro não pode voltar para a pasta limpa pelo Playwright (era o defeito do 1º run)
    expect(axe.match(/function registrarRota[\s\S]*?\n\}/)?.[0] ?? "").not.toContain("PASTA,");
    // cada origem sobe a pasta como artefato próprio
    for (const nome of ["grupo-${{ matrix.grupo }}", "descartavel", "contraste"]) {
      const sobe = CI.indexOf(`name: axe-rotas-${nome}-`);
      expect(sobe, `artefato axe-rotas-${nome}`).toBeGreaterThan(0);
      expect(CI.slice(sobe, sobe + 260)).toContain("path: axe-rotas/");
      // só a varredura que chegou ao fim sobe o registro
      expect(CI.slice(sobe - 120, sobe)).toContain("if: success()");
      // e, com sucesso, o registro tem de existir: um upload ignorado deixaria o de uma
      // tentativa anterior valer no rerun parcial (falso verde)
      expect(CI.slice(sobe - 60, sobe)).toContain("if-no-files-found: error");
    }
    // o if: success() só vale se nenhum passo dos jobs de origem puder falhar calado:
    // com continue-on-error, uma varredura parada no meio subiria como concluída
    // Regra estrita, sem interpretar o YAML: nas linhas que não são comentário, os
    // três jobs não têm continue-on-error com NENHUM valor (nem "false": quem
    // precisar dele aqui muda esta prova, que reprova alto e nunca dá verde), e o
    // arquivo não tem âncora nem merge (&nome, <<:), por onde a chave chegaria de
    // fora do corpo do job.
    const YML = CI.replace(/\r\n/g, "\n");
    const linhas = (texto: string) => texto.split("\n").filter((l) => !/^\s*#/.test(l));
    expect(linhas(YML).filter((l) => /(^|[\s[{,:-])&[^\s&>|;]|<<\s*:/.test(l))).toEqual([]);
    for (const job of ["banco-descartavel", "e2e-agendamento-axe", "contraste-e2e"]) {
      const ini = YML.indexOf(`\n  ${job}:\n`);
      expect(ini, `job ${job}`).toBeGreaterThan(0);
      // o corpo vai até a próxima linha com dois espaços ou menos (o próximo job)
      const corpo = YML.slice(ini + 1).split(/\n(?= {0,2}[^\s#])/)[0]!;
      expect(
        linhas(corpo).filter((l) => /continue-on-error/i.test(l)),
        `continue-on-error no job ${job}`,
      ).toEqual([]);
    }
    // e a origem dos jobs que não são da matriz vem do ambiente do passo
    expect(CI.match(/E2E_ROTAS_ORIGEM: descartavel/g)?.length).toBe(2);
    expect(CI.match(/E2E_ROTAS_ORIGEM: contraste/g)?.length).toBe(1);
  });
});

describe.skipIf(!PASTA)("prova da cobertura do axe: os registros do e2e deste run", () => {
  it("o registro existe e tem as cinco origens", () => {
    expect(existsSync(PASTA!), `pasta ${PASTA}`).toBe(true);
    const { arquivos, caminhos } = lerRegistros(PASTA!);
    expect(arquivos.sort(), "uma origem a menos: o artefato dela não chegou").toEqual([
      "rotas-contraste.txt",
      "rotas-descartavel.txt",
      "rotas-grupo-1.txt",
      "rotas-grupo-2.txt",
      "rotas-grupo-3.txt",
    ]);
    expect(caminhos.length).toBeGreaterThan(50);
  });

  it("toda página fora de PENDENTES e ISENTAS foi varrida de verdade", () => {
    const { caminhos } = lerRegistros(PASTA!);
    expect(
      paginasNaoVarridas(rotasDoApp(), caminhos),
      "página que nenhum axe tocou neste run: o spec cita o caminho mas não varre a tela",
    ).toEqual([]);
  });
});
