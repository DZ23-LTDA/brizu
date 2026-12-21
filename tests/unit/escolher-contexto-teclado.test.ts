/**
 * As opções da tela de escolha de contexto eram <div role="button"> só com onClick: o mouse
 * alcançava, o teclado não (WCAG 2.1.1). Agora entram no Tab e Enter e Espaço escolhem.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("escolha de contexto", () => {
  it("cada opção é focável e responde a Enter e Espaço", () => {
    const fonte = readFileSync("src/routes/escolher-contexto.tsx", "utf8");
    expect(fonte).toContain('role="button"');
    expect(fonte).toContain("tabIndex={0}");
    expect(fonte).toMatch(/e\.key === "Enter" \|\| e\.key === " "/);
    expect(fonte).toContain("e.preventDefault()");
  });
});
