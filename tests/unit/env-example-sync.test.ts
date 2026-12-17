import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  ESQUEMA,
  OBRIGATORIAS,
  STRIPE_SIMULADA,
  VALVULA_SEM_BANCO,
} from "@/lib/config/ambiente.server";

/**
 * O esquema (`src/lib/config/ambiente.server.ts`) diz quais variáveis o app lê;
 * o `.env.example` é o mapa de provisionamento. Os dois têm de bater, e todo
 * nome que o código lê tem de estar no esquema.
 *
 * Por que isso importa: quando o modelo atrasa em relação ao código, quem sobe
 * produção a partir dele sobe com integração morta, e o defeito não aparece no
 * build, no teste nem no healthcheck: aparece na primeira cobrança que não é
 * criada. Foi assim que vinte nomes ficaram de fora (entre eles `WOOVI_APP_ID`,
 * os dois `PAYMENTS_*_WEBHOOK_SECRET` e `WHATSAPP_WEBHOOK_SECRET`).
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

/** As formas em que o código lê o ambiente pelo nome literal. */
const LEITURA =
  /process\.env\.([A-Z][A-Z0-9_]+)|process\.env\["([A-Z][A-Z0-9_]+)"\]|\b(?:getEnv|lerAmbiente|lerAmbientePublico|env)\(\s*"([A-Z][A-Z0-9_]+)"|import\.meta\.env\.(VITE_[A-Z0-9_]+)/g;

const nomeDe = (m: RegExpMatchArray) => m[1] ?? m[2] ?? m[3] ?? m[4];

function lidosPeloCodigo(): Set<string> {
  const lidos = new Set<string>();
  for (const arquivo of arquivosDeCodigo(join(RAIZ, "src"))) {
    for (const m of readFileSync(arquivo, "utf8").matchAll(LEITURA)) {
      const nome = nomeDe(m);
      if (nome && !DO_RUNTIME.has(nome)) lidos.add(nome);
    }
  }
  return lidos;
}

const MODELO = readFileSync(join(RAIZ, ".env.example"), "utf8");
/** Documentado = linha `NOME=` ativa ou comentada (`# NOME=`, opcional com padrão). */
const DOCUMENTADOS = new Set(
  Array.from(MODELO.matchAll(/^(?:#\s*)?([A-Z][A-Z0-9_]+)=/gm), (m) => m[1] as string),
);
/** Variáveis do Playwright (seção 14 do modelo): lidas pelos testes, fora do app. */
const DO_PLAYWRIGHT = (n: string) => n.startsWith("E2E_");
const NO_ESQUEMA = new Set(Object.keys(ESQUEMA));

describe("provisionamento: esquema, código e .env.example batem", () => {
  it("todo nome que o código lê está no esquema", () => {
    const fora = [...lidosPeloCodigo()]
      .filter((n) => !NO_ESQUEMA.has(n) && n !== VALVULA_SEM_BANCO && n !== STRIPE_SIMULADA)
      .sort();
    expect(fora, `ponha no ESQUEMA de ambiente.server.ts: ${fora.join(", ")}`).toEqual([]);
  });

  it("todo nome do esquema está documentado no .env.example", () => {
    const faltando = [...NO_ESQUEMA].filter((n) => !DOCUMENTADOS.has(n)).sort();
    expect(faltando, `documente no .env.example: ${faltando.join(", ")}`).toEqual([]);
  });

  it("as obrigatórias da partida estão em linha ATIVA (comentada é só para opcional)", () => {
    const ativas = new Set(
      Array.from(MODELO.matchAll(/^([A-Z][A-Z0-9_]+)=/gm), (m) => m[1] as string),
    );
    const soComentadas = OBRIGATORIAS.map((grupo) => grupo[0] as string).filter(
      (n) => !ativas.has(n),
    );
    expect(soComentadas, `descomente no .env.example: ${soComentadas.join(", ")}`).toEqual([]);
  });

  it("todo nome do .env.example está no esquema (nada documentado à toa)", () => {
    const sobrando = [...DOCUMENTADOS]
      .filter((n) => !NO_ESQUEMA.has(n) && !DO_PLAYWRIGHT(n) && !DO_RUNTIME.has(n))
      .sort();
    expect(sobrando, `ponha no esquema ou tire do .env.example: ${sobrando.join(", ")}`).toEqual(
      [],
    );
  });

  it("a válvula de teste sem banco NÃO está no .env.example nem no esquema", () => {
    expect(DOCUMENTADOS.has(VALVULA_SEM_BANCO)).toBe(false);
    expect(NO_ESQUEMA.has(VALVULA_SEM_BANCO)).toBe(false);
  });

  it("a válvula da Stripe simulada do e2e NÃO está no .env.example nem no esquema", () => {
    expect(DOCUMENTADOS.has(STRIPE_SIMULADA)).toBe(false);
    expect(NO_ESQUEMA.has(STRIPE_SIMULADA)).toBe(false);
  });

  it("o detector encontra as formas de leitura", () => {
    // Sem isto, quebrar o regex deixaria o teste verde sem checar nada.
    const amostra = `
      const a = process.env.ALGUM_SEGREDO;
      const b = process.env["OUTRO_SEGREDO"];
      const c = getEnv("TERCEIRO_SEGREDO");
      const d = lerAmbiente("QUARTO_SEGREDO");
      const d2 = lerAmbientePublico("QUARTO_PUBLICO");
      const e = env("QUINTO_SEGREDO", "padrao");
      const f = import.meta.env.VITE_SEXTO;
    `;
    expect(Array.from(amostra.matchAll(LEITURA), nomeDe)).toEqual([
      "ALGUM_SEGREDO",
      "OUTRO_SEGREDO",
      "TERCEIRO_SEGREDO",
      "QUARTO_SEGREDO",
      "QUARTO_PUBLICO",
      "QUINTO_SEGREDO",
      "VITE_SEXTO",
    ]);
  });

  it("o código lê de fato dezenas de nomes (a busca não pode ficar vazia)", () => {
    expect(lidosPeloCodigo().size).toBeGreaterThanOrEqual(80);
  });
});
