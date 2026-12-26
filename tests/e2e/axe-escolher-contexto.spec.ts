/**
 * Dimensão 6 (acessibilidade), fatia 5d: a tela de escolha de contexto (/escolher-contexto). Ela só
 * aparece para quem tem 2 ou mais contextos; com um só, pula sozinha. A conta de teste
 * ci-semente-multi (tests/e2e/fixtures/usuario-com-dois-contextos.sql) é profissional da loja B e
 * cliente da loja A. Axe WCAG 2.2 AA nos dois temas, em 390 e 1280 px, e a escolha só com o teclado
 * (Tab até uma opção e Enter leva a uma tela fora da escolha).
 *
 * Roda no grupo 3 de scripts/e2e/agendamento-banco-local.sh. A senha vem de E2E_CLIENTE_SENHA (a
 * mesma das contas da semente) e não vai a trace, vídeo nem captura: o arquivo os desliga.
 */
import { expect, test } from "@playwright/test";

import { abrirContexto, carregarTela, conferirAxe, LARGURAS, TEMAS } from "./support/axe";
import { injetarSessao } from "./support/equipe-de-teste";
import { requireE2EEnv } from "./support/safety";

test.use({ trace: "off", video: "off", screenshot: "off" });
test.describe.configure({ timeout: 180_000 });

const EMAIL = "ci-semente-multi@teste.invalid";

for (const l of LARGURAS)
  for (const tema of TEMAS)
    test(`axe: escolha de contexto, ${l.nome}, ${tema}`, async ({ browser }) => {
      const ctx = await abrirContexto(browser, l, tema);
      const page = await ctx.newPage();
      try {
        await injetarSessao(page, EMAIL, requireE2EEnv("E2E_CLIENTE_SENHA"));
        await carregarTela(page, "/escolher-contexto", /^Como você quer entrar\?$/, tema);
        // as duas opções (profissional da loja B e cliente da loja A) estão na tela
        await expect(page.getByRole("button")).toHaveCount(2);
        await conferirAxe(page, `escolher-contexto ${l.nome} ${tema}`);
      } finally {
        await ctx.close();
      }
    });

test("escolha de contexto só com o teclado: Tab até uma opção e Enter sai da escolha", async ({
  browser,
}) => {
  const ctx = await abrirContexto(browser, LARGURAS[1]!, "light");
  const page = await ctx.newPage();
  try {
    await injetarSessao(page, EMAIL, requireE2EEnv("E2E_CLIENTE_SENHA"));
    await carregarTela(page, "/escolher-contexto", /^Como você quer entrar\?$/, "light");
    for (let i = 0; i < 20; i += 1) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => document.activeElement?.getAttribute("role") === "button"))
        break;
    }
    expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("button");
    await page.keyboard.press("Enter");
    await expect(page).not.toHaveURL(/escolher-contexto/, { timeout: 60_000 });
  } finally {
    await ctx.close();
  }
});
