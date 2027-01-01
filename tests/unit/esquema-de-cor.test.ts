import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

const css = readFileSync("src/styles.css", "utf8");

// sem color-scheme o navegador desenha o ícone dos campos de data e hora em preto também no tema escuro
it.each([
  [":root", "light"],
  [':root[data-theme="dark"]', "dark"],
  ["iframe", "light"],
])("%s declara color-scheme: %s", (seletor, esquema) => {
  const inicio = css.search(new RegExp(`^\\s*${seletor.replace(/[[\]]/g, "\\$&")} \\{`, "m"));
  expect(inicio).toBeGreaterThanOrEqual(0);
  const bloco = css.slice(inicio, css.indexOf("}", inicio));
  expect(bloco).toContain(`color-scheme: ${esquema};`);
});
