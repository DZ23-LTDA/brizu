import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { ambienteDoApp } from "../../scripts/e2e/subir-app.mjs";

/* A prova de tela nunca cai no banco herdado do ambiente: o endereço é dito, ou o app não sobe. */
const HERDADO = {
  SUPABASE_URL: "http://compartilhado.test",
  VITE_SUPABASE_URL: "http://compartilhado.test",
  SUPABASE_PUBLISHABLE_KEY: "publica-herdada",
  VITE_SUPABASE_PUBLISHABLE_KEY: "publica-herdada",
  SUPABASE_SERVICE_ROLE_KEY: "servico-herdada",
  SB_SERVICE_ROLE_KEY: "servico-herdada",
  SUPABASE_DB_URL: "postgres://compartilhado.test",
  DATABASE_URL: "postgres://compartilhado.test",
};

describe("subir o app para a prova de tela", () => {
  it.each([undefined, "", "  "])("recusa com E2E_SUPABASE_URL em %j", (url) => {
    expect(() => ambienteDoApp({ ...HERDADO, E2E_SUPABASE_URL: url })).toThrow(/^RECUSADO/);
  });

  it("o comando para antes de subir, com código de erro", () => {
    const { status, stderr } = spawnSync(process.execPath, ["scripts/e2e/subir-app.mjs"], {
      env: { ...process.env, ...HERDADO, E2E_SUPABASE_URL: "" },
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(status).toBe(2);
    expect(stderr).toContain("RECUSADO");
  });

  it("nada do banco herdado chega ao app, nem a chave de serviço", () => {
    const env = ambienteDoApp({ ...HERDADO, E2E_SUPABASE_URL: "http://127.0.0.1:54321" });
    expect(env.SUPABASE_URL).toBe("http://127.0.0.1:54321");
    expect(env.VITE_SUPABASE_URL).toBe("http://127.0.0.1:54321");
    expect(JSON.stringify(env)).not.toMatch(/herdada|compartilhado/);
  });

  it("as chaves ditas junto com o endereço valem", () => {
    const env = ambienteDoApp({
      ...HERDADO,
      E2E_SUPABASE_URL: "http://127.0.0.1:54321",
      E2E_SUPABASE_PUBLISHABLE_KEY: "publica",
      E2E_SUPABASE_SERVICE_ROLE_KEY: "servico",
    });
    expect(env.VITE_SUPABASE_PUBLISHABLE_KEY).toBe("publica");
    expect(env.SUPABASE_SERVICE_ROLE_KEY).toBe("servico");
  });

  it("o Playwright só sobe o app por aqui, e não aproveita sozinho um que já esteja no ar", () => {
    const config = readFileSync("playwright.config.ts", "utf8");
    expect(config).toContain("node scripts/e2e/subir-app.mjs");
    expect(config).toContain("reuseExistingServer: false");
  });
});
