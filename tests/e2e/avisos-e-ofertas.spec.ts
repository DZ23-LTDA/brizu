/**
 * "Avisos e ofertas" em /app/perfil (F27-8): o cliente liga o consentimento de
 * marketing de uma loja, a escolha continua depois de recarregar, e desliga. No
 * celular, claro e escuro, com axe e sem estouro lateral.
 *
 * Roda por scripts/e2e/agendamento-banco-local.sh, depois de
 * fixtures/avisos-e-ofertas.sql (telefone do cliente comum 1 confirmado).
 */
import { expect, test } from "@playwright/test";

import { abrirContexto, carregarTela, conferirAxe, LARGURAS, TEMAS } from "./support/axe";
import { entrar } from "./support/equipe-de-teste";
import { medirTela } from "./support/medidas-de-tela";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

test.describe.configure({ mode: "serial", timeout: 180_000 });

const celular = LARGURAS[0];

for (const tema of TEMAS)
  test(`avisos e ofertas: liga, continua ligado e desliga, ${celular.nome}, ${tema}`, async ({
    browser,
  }) => {
    assertMutableE2ETarget("marketing consent in the client profile");
    const token = requireE2EEnv("E2E_BOOK_TOKEN");
    const ctx = await abrirContexto(browser, celular, tema);
    const page = await ctx.newPage();
    try {
      await entrar(
        page,
        requireE2EEnv("E2E_CLIENTE_EMAIL"),
        requireE2EEnv("E2E_CLIENTE_SENHA"),
        /minha conta/i,
      );
      const chave = page.getByRole("switch", { name: new RegExp(token) });
      await carregarTela(page, "/app/perfil", /^Perfil$/, tema);
      await expect(chave).toHaveAttribute("aria-checked", "false");

      await chave.click();
      await expect(chave).toHaveAttribute("aria-checked", "true");
      await carregarTela(page, "/app/perfil", /^Perfil$/, tema);
      await expect(chave).toHaveAttribute("aria-checked", "true");
      await conferirAxe(page, `avisos e ofertas ligado ${celular.nome} ${tema}`);
      const medidas = await medirTela(page, celular.celular);
      expect(medidas.estouro).toBeFalsy();
      expect(medidas.foraDaTela).toEqual([]);
      expect(medidas.alvosPequenos).toEqual([]);

      await chave.click();
      await expect(chave).toHaveAttribute("aria-checked", "false");
      await carregarTela(page, "/app/perfil", /^Perfil$/, tema);
      await expect(chave).toHaveAttribute("aria-checked", "false");
    } finally {
      await ctx.close();
    }
  });
