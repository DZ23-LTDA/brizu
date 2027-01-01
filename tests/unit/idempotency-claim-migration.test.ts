import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PASTA = join(process.cwd(), "supabase", "migrations");

describe("claim em andamento do webhook da Woovi (B9)", () => {
  it("as migrações garantem que response_status e response_body aceitam nulo", () => {
    const sql = readdirSync(PASTA)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .map((f) => readFileSync(join(PASTA, f), "utf8"))
      .join("\n");
    for (const coluna of ["response_status", "response_body"]) {
      expect(sql).toMatch(
        new RegExp(`idempotency_keys\\s+ALTER\\s+COLUMN\\s+${coluna}\\s+DROP\\s+NOT\\s+NULL`, "i"),
      );
    }
    // e nenhuma migração posterior volta a exigir valor
    expect(sql).not.toMatch(/idempotency_keys\s+ALTER\s+COLUMN\s+response_\w+\s+SET\s+NOT\s+NULL/i);
  });

  it("o webhook grava o claim em andamento (status nulo, com token de posse)", () => {
    const rota = readFileSync(
      join(process.cwd(), "src", "routes", "api", "public", "hooks", "woovi-webhook.ts"),
      "utf8",
    );
    expect(rota).toMatch(/response_status:\s*null,\s*response_body:\s*\{\s*claim:\s*token\s*\}/);
  });
});
