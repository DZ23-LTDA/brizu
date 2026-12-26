/**
 * Registro do servidor não recebe `error.message` solto: usa-se `resumoDoErro`. O que já existia
 * está listado em `registro-sem-erro-cru.json`, e a lista só pode encolher.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import permitido from "./registro-sem-erro-cru.json";

const arquivos = (pasta: string): string[] =>
  readdirSync(pasta, { withFileTypes: true }).flatMap((e) => {
    const caminho = join(pasta, e.name).replaceAll("\\", "/");
    if (e.isDirectory()) return arquivos(caminho);
    // `.tsx` é tela: o registro dela fica no aparelho de quem usa
    return caminho.endsWith(".ts") ? [caminho] : [];
  });

/** Quantas chamadas de `logger.*` do texto levam `.message` direto nos argumentos. */
function chamadasComErroCru(texto: string): number {
  let total = 0;
  for (const m of texto.matchAll(/logger\.(warn|error|info|debug)\(/g)) {
    let fim = m.index + m[0].length;
    for (let abertos = 1; abertos && fim < texto.length; fim++) {
      if (texto[fim] === "(") abertos++;
      else if (texto[fim] === ")") abertos--;
    }
    if (/\.message\b/.test(texto.slice(m.index, fim))) total++;
  }
  return total;
}

describe("error.message no registro do servidor", () => {
  it("reconhece a chamada com o erro cru e aceita a que usa o resumo", () => {
    expect(chamadasComErroCru('logger.warn("x; y", { erro: error.message });')).toBe(1);
    expect(chamadasComErroCru('logger.error("x", (e as Error).message);')).toBe(1);
    expect(chamadasComErroCru('logger.warn("x", { erro: resumoDoErro(error) });')).toBe(0);
  });

  it("console.* fora do registrador não leva o texto do erro sem limpar", () => {
    const crus = arquivos("src").filter((a) =>
      [...readFileSync(a, "utf8").matchAll(/console\.(log|info|warn|error)\([^;]*?\);/g)].some(
        (m) => /\.message\b/.test(m[0]) && !m[0].includes("limparTexto("),
      ),
    );
    // os que sobram rodam no navegador de quem usa, não no servidor
    expect(crus.sort()).toEqual([
      "src/lib/financeiro/devolver-no-balcao.ts",
      "src/lib/financeiro/formas-de-pagamento.ts",
      "src/lib/financeiro/gorjetas.ts",
    ]);
  });

  it("nenhum arquivo ganha ocorrência nova, e a lista não fica com folga", () => {
    const teto: Record<string, number> = permitido;
    const agora = Object.fromEntries(
      arquivos("src")
        .map((a) => [a, chamadasComErroCru(readFileSync(a, "utf8"))] as const)
        .filter(([, n]) => n > 0),
    );
    expect(agora).toEqual(teto);
  });
});
