/**
 * Dimensão 6 (acessibilidade), fatia 4, J3: o cliente final só com o teclado. Perfil percorrido com
 * Tab (nome, foco visível medido, sem armadilha, ordem), "Excluir minha conta" aberto com Enter a
 * partir do link do perfil (a tela só abre: nada é excluído) e a tela de exclusão também percorrida.
 *
 * Roda no grupo 2 de scripts/e2e/agendamento-banco-local.sh, com o cliente comum da semente.
 */
import { expect, test } from "@playwright/test";

import { abrirContexto, carregarTela, LARGURAS, TEMAS } from "./support/axe";
import { entrar } from "./support/equipe-de-teste";
import { requireE2EEnv } from "./support/safety";
import { passeioDaPagina } from "./support/teclado";

test.describe.configure({ timeout: 240_000 });

const DESKTOP = LARGURAS.filter((l) => !l.celular);
const CELULAR = LARGURAS.filter((l) => l.celular);

for (const tema of TEMAS)
  for (const l of [...DESKTOP, ...CELULAR])
    test(`teclado (J3): perfil e exclusão da conta, ${l.nome}, ${tema}`, async ({ browser }) => {
      const ctx = await abrirContexto(browser, l, tema);
      const page = await ctx.newPage();
      try {
        await entrar(
          page,
          requireE2EEnv("E2E_CLIENTE_EMAIL"),
          requireE2EEnv("E2E_CLIENTE_SENHA"),
          /minha conta/i,
        );
        await carregarTela(page, "/app/perfil", /^Perfil$/, tema);
        await passeioDaPagina(page, `perfil ${l.nome} ${tema}`);

        // do link do perfil à tela de exclusão, só com o teclado (não exclui nada)
        const excluir = page.getByRole("link", { name: /Excluir minha conta/i });
        await excluir.focus();
        await expect(excluir).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(/\/conta\/excluir$/);
        await expect(
          page.getByRole("heading", { level: 1, name: /^Excluir minha conta$/ }),
        ).toBeVisible({ timeout: 60_000 });
        await passeioDaPagina(page, `exclusão da conta ${l.nome} ${tema}`);
      } finally {
        await ctx.close();
      }
    });
