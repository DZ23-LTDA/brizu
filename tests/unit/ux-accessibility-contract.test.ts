import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("contratos de acessibilidade e recuperação", () => {
  it("dá nome acessível ao botão que abre o menu administrativo móvel", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/routes/_authenticated/admin/route.tsx"),
      "utf8",
    );
    expect(source).toContain('aria-label="Abrir menu de navegação"');
  });

  it("o error boundary invalida a rota antes de resetar", () => {
    const source = readFileSync(resolve(process.cwd(), "src/routes/__root.tsx"), "utf8");
    expect(source).toContain(
      "recoverFailedRoute({ invalidate: () => router.invalidate(), reset })",
    );
  });
});
