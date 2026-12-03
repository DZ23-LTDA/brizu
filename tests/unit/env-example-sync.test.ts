import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * O `.env.example` é o único mapa de provisionamento que existe. Quando ele
 * atrasa em relação ao código, quem sobe produção a partir dele sobe com
 * integração morta — e o defeito não aparece no build, no teste nem no
 * healthcheck: aparece na primeira cobrança que não é criada.
 *
 * Foi assim que vinte nomes ficaram de fora, entre eles `WOOVI_APP_ID` (sem o
 * qual não existe PIX), os dois `PAYMENTS_*_WEBHOOK_SECRET` (assinatura da
 * Stripe) e `WHATSAPP_WEBHOOK_SECRET`. Todos fail-closed, então o resultado
 * seria indisponibilidade em vez de brecha — melhor assim, e ainda assim o pior
 * tipo de plantão, porque nada diz o que faltou.
 */

const RAIZ = resolve(__dirname, "..", "..");

/** Nomes que o processo recebe do ambiente de execução, não do `.env`. */
const DO_RUNTIME = new Set(["NODE_ENV", "PORT", "HOST", "NITRO_PRESET", "npm_package_version"]);

function arquivosDeCodigo(dir: string, saida: string[] = []): string[] {
  for (const nome of readdirSync(dir)) {
    if (nome === "node_modules" || nome === "__tests__") continue;
    const caminho = join(dir, nome);
    if (statSync(caminho).isDirectory()) arquivosDeCodigo(caminho, saida);
    else if (/\.tsx?$/.test(nome) && !/\.test\.tsx?$/.test(nome)) saida.push(caminho);
  }
  return saida;
}

/** As três formas em que o código lê o ambiente. */
const LEITURA =
  /process\.env\.([A-Z][A-Z0-9_]+)|process\.env\["([A-Z][A-Z0-9_]+)"\]|\bgetEnv\(\s*"([A-Z][A-Z0-9_]+)"/g;

describe("provisionamento", () => {
  it("todo nome de ambiente que o código lê está documentado no .env.example", () => {
    const lidos = new Set<string>();
    for (const arquivo of arquivosDeCodigo(join(RAIZ, "src"))) {
      const src = readFileSync(arquivo, "utf8");
      for (const m of src.matchAll(LEITURA)) {
        const nome = m[1] ?? m[2] ?? m[3];
        if (nome && !DO_RUNTIME.has(nome)) lidos.add(nome);
      }
    }

    const modelo = readFileSync(join(RAIZ, ".env.example"), "utf8");
    const documentados = new Set(
      Array.from(modelo.matchAll(/^([A-Z][A-Z0-9_]+)=/gm), (m) => m[1] as string),
    );

    // `VITE_*` também é lido via import.meta.env; o que interessa aqui é que o
    // nome exista no modelo, e eles existem.
    const faltando = Array.from(lidos)
      .filter((n) => !documentados.has(n))
      .sort();

    expect(faltando, `documente no .env.example: ${faltando.join(", ")}`).toEqual([]);
  });

  it("o detector encontra as três formas de leitura", () => {
    // Sem isto, quebrar o regex deixaria o teste verde sem checar nada.
    const amostra = `
      const a = process.env.ALGUM_SEGREDO;
      const b = process.env["OUTRO_SEGREDO"];
      const c = getEnv("TERCEIRO_SEGREDO");
    `;
    const achados = Array.from(amostra.matchAll(LEITURA), (m) => m[1] ?? m[2] ?? m[3]);
    expect(achados).toEqual(["ALGUM_SEGREDO", "OUTRO_SEGREDO", "TERCEIRO_SEGREDO"]);
  });
});
