import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Os avisos (sonner com richColors) usam as cores dos tokens de situação, não as do
// sonner: o vermelho dele dava 4,35:1 no aviso CRÍTICO. A razão de cada par é provada
// nos dois temas por tests/unit/contraste-tokens.test.ts; aqui, que o aviso usa o par.
const css = readFileSync("src/styles.css", "utf8");
const inicio = css.indexOf(":root [data-sonner-toaster][data-sonner-theme] {");
// só a regra dos avisos: do seletor até a primeira chave que fecha
const regra = inicio < 0 ? "" : css.slice(inicio, css.indexOf("}", inicio) + 1);

describe("avisos com as cores dos tokens de situação", () => {
  it("a regra dos avisos existe em src/styles.css", () => {
    expect(inicio).toBeGreaterThanOrEqual(0);
  });

  it.each([
    ["success", "sucesso"],
    ["warning", "aviso"],
    ["error", "erro"],
    ["info", "info"],
  ])("o tipo %s usa o fundo e o texto de status-%s", (tipo, familia) => {
    expect(regra).toContain(`--${tipo}-bg: var(--status-${familia}-bg);`);
    expect(regra).toContain(`--${tipo}-text: var(--status-${familia}-fg);`);
    expect(regra).toContain(`--${tipo}-border: var(--status-${familia}-fg);`);
  });

  it("nenhuma cor solta no bloco dos avisos", () => {
    expect(regra).not.toMatch(/#[0-9a-f]{3,8}|hsl\(|rgb\(|oklch\(/i);
  });

  // a razão de cada par é medida no claro e no escuro pelo teste de contraste (ESCURO
  // sobrepõe o bloco :root[data-theme="dark"]); aqui só se confere que os pares estão lá
  it("os pares dos quatro tipos estão no teste de contraste", () => {
    const pares = readFileSync("tests/unit/contraste-tokens.test.ts", "utf8");
    for (const familia of ["sucesso", "aviso", "erro", "info"]) {
      expect(pares).toContain(`["status-${familia}-fg", "status-${familia}-bg", 4.5]`);
    }
  });
});
