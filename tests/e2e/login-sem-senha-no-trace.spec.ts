/**
 * PROVA de que a senha da equipe de teste não vai para o trace: o teste loga (na
 * página do teste e num navegador novo, os dois caminhos do login) e FALHA DE
 * PROPÓSITO, para o Playwright guardar o trace ("retain-on-failure"). Depois,
 * scripts/e2e/conferir-trace-sem-senha.mjs abre o trace e procura a senha.
 *
 * Só roda com E2E_PROVA_TRACE=1 (fora disso é pulado: ele sempre falha). Precisa
 * de uma conta das fixtures do banco local: E2E_DONA_EMAIL e E2E_DONA_SENHA.
 */
import { writeFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

import { entrar, navegadorLogado } from "./support/equipe-de-teste";
import { requireE2EEnv } from "./support/safety";

test.skip(process.env.E2E_PROVA_TRACE !== "1", "só na prova do trace (E2E_PROVA_TRACE=1)");

test("prova do trace: loga e falha de propósito", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const email = requireE2EEnv("E2E_DONA_EMAIL");
  const senha = requireE2EEnv("E2E_DONA_SENHA");

  await entrar(page, email, senha, /\(dono\)/i);
  await expect(page).toHaveURL(/\/admin/);

  const { contexto, page: outra } = await navegadorLogado(browser, {
    email,
    senha,
    contexto: /\(dono\)/i,
  });
  try {
    await expect(outra).toHaveURL(/\/admin/);
    // a marca prova que os dois logins deram certo e a falha é a de propósito
    // (uma falha antes, no login, também guardaria um trace sem a senha)
    if (process.env.E2E_PROVA_MARCA) writeFileSync(process.env.E2E_PROVA_MARCA, "logou");
    // a falha de propósito: o trace fica guardado com os dois logins dentro
    expect(false, "falha de propósito para guardar o trace").toBe(true);
  } finally {
    await contexto.close();
  }
});
