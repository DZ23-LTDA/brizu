import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Arquivos já migrados para `lerAmbiente` (M10-A, A4 em diante): não podem
 * voltar a ler `process.env` direto. A lista cresce a cada fatia (A5 a A8); na
 * A9 ela vira a regra de lint que proíbe `process.env` fora de `src/lib/config`.
 */
const MIGRADOS = [
  // A4
  "src/server.ts",
  // A5: Supabase e infraestrutura do servidor
  "src/integrations/supabase/client.server.ts",
  "src/lib/health.server.ts",
  "src/lib/blog-views.server.ts",
  "src/lib/marketplace-analytics.server.ts",
  "src/lib/quest/auth-api.server.ts",
  "src/lib/rate-limit.server.ts",
  "src/lib/auth-otp.functions.ts",
  // A5b: arquivos que rodam nos dois lados (leem por lerAmbientePublico).
  // src/lib/mobile/store-links.ts fica de fora: é compartilhado byte a byte com o
  // outro repositório; muda junto com ele (A9).
  "src/integrations/supabase/client.ts",
  "src/integrations/supabase/auth-middleware.ts",
  "src/lib/public-url.ts",
  "src/routes/__root.tsx",
  "src/routes/[.]well-known/indexnow[.]txt.ts",
];

/** Leitura direta do ambiente do processo (o `NODE_ENV` do runtime é a exceção). */
const LEITURA_DIRETA = /\bprocess\s*(?:\.\s*env|\[\s*["'`]env["'`]\s*\])(?!\.NODE_ENV\b)/;

const RAIZ = resolve(__dirname, "..", "..");

describe("arquivos migrados leem o ambiente só por lerAmbiente", () => {
  it.each(MIGRADOS)("%s", (arquivo) => {
    const linhas = readFileSync(resolve(RAIZ, arquivo), "utf8")
      .split("\n")
      .map((linha, i) => ({ linha, n: i + 1 }))
      .filter(({ linha }) => LEITURA_DIRETA.test(linha) && !/^\s*(\/\/|\*)/.test(linha));
    expect(linhas.map(({ n, linha }) => `${n}: ${linha.trim()}`)).toEqual([]);
  });

  it("o detector pega a leitura direta e deixa passar o NODE_ENV", () => {
    expect(LEITURA_DIRETA.test("const x = process.env.SUPABASE_URL;")).toBe(true);
    expect(LEITURA_DIRETA.test('const x = process.env["X"];')).toBe(true);
    expect(LEITURA_DIRETA.test("const { X } = process.env;")).toBe(true);
    expect(LEITURA_DIRETA.test('const x = process["env"].X;')).toBe(true);
    expect(LEITURA_DIRETA.test("const x = globalThis.process.env.X;")).toBe(true);
    expect(LEITURA_DIRETA.test('if (process.env.NODE_ENV === "production")')).toBe(false);
  });
});
