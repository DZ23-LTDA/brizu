import { expect, type Page } from "@playwright/test";

/** Entra com e-mail e senha e, se a conta tiver mais de um contexto, escolhe o pedido. */
export async function entrar(page: Page, email: string, senha: string, contexto: RegExp) {
  await page.goto("/login");
  await page.waitForSelector("#email:not([disabled])", { timeout: 120_000 });
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(senha);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
  if (/escolher-contexto/.test(page.url())) {
    await page.getByText(contexto).first().click();
    await expect(page).not.toHaveURL(/escolher-contexto/, { timeout: 60_000 });
  }
}
