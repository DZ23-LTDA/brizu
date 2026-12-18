import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import path from "node:path";

/**
 * Guarda de fronteira Lovable (frontend) x Quest (servidor).
 * Nenhum segredo de servidor pode aparecer em código que vai para o browser.
 */
const FORBIDDEN = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "EVOLUTION_API_KEY",
  "META_APP_SECRET",
  "GOOGLE_CLIENT_SECRET",
  "RESEND_API_KEY",
  "CRON_SECRET",
];

const CLIENT_EXTS = new Set([".ts", ".tsx"]);

function collectClientFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      collectClientFiles(full, acc);
      continue;
    }
    const ext = path.extname(entry);
    if (!CLIENT_EXTS.has(ext)) continue;
    // *.server.ts e src/server/** são bloqueados do bundle do cliente por design.
    if (entry.includes(".server.")) continue;
    if (full.includes(`${path.sep}server${path.sep}`)) continue;
    // Rotas de API são handlers de servidor, não vão para o bundle do browser.
    if (full.includes(`${path.sep}routes${path.sep}api${path.sep}`)) continue;
    acc.push(full);
  }
  return acc;
}

describe("fronteira de segredos do frontend", () => {
  const componentsDir = path.resolve(process.cwd(), "src/components");
  const routesDir = path.resolve(process.cwd(), "src/routes");
  const contractsDir = path.resolve(process.cwd(), "src/lib/contracts");

  const files = [componentsDir, routesDir, contractsDir]
    .filter((d) => existsSync(d))
    .flatMap((d) => collectClientFiles(d));

  it("encontra arquivos de cliente para auditar", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(FORBIDDEN)("não lê o valor de %s em código de cliente", (secret) => {
    // Citar o NOME do segredo em documentação/copy é permitido.
    // Proibido é LER o valor: process.env.X, import.meta.env.X, Deno.env.get("X").
    const reads = new RegExp(
      `(process\\.env(\\.|\\[["'])${secret}|import\\.meta\\.env(\\.|\\[["'])${secret}|Deno\\.env\\.get\\(["']${secret})`,
    );
    const offenders = files.filter((f) => reads.test(readFileSync(f, "utf8")));
    expect(offenders, `Segredo ${secret} lido em: ${offenders.join(", ")}`).toEqual([]);
  });

  it("o exemplo de env de produção só declara variáveis VITE_", () => {
    const examplePath = path.resolve(process.cwd(), ".env.production.example");
    expect(existsSync(examplePath)).toBe(true);
    const declared = readFileSync(examplePath, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("#"))
      .map((l) => l.split("=")[0]);
    expect(declared.length).toBeGreaterThan(0);
    for (const key of declared) expect(key.startsWith("VITE_")).toBe(true);
  });
});
