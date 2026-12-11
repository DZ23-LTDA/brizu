import { expect, type Page } from "@playwright/test";

/**
 * Entra com e-mail e senha e, se a conta tiver mais de um contexto, escolhe o pedido.
 *
 * A senha não vai para o relatório: o call log do Playwright traz o valor de
 * `fill(...)` quando o campo não fica editável a tempo, e o erro original iria
 * inteiro para o log do CI. Qualquer falha aqui sai como um erro novo, sem a
 * senha na mensagem nem na pilha, e sem o erro original em `cause`.
 */
export async function entrar(page: Page, email: string, senha: string, contexto: RegExp) {
  try {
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
  } catch (erro) {
    throw new Error(`o login falhou: ${semSenha(erro, senha)}`);
  }
}

/** Texto do erro (mensagem e pilha) com toda ocorrência da senha trocada por um marcador. */
export function semSenha(erro: unknown, senha: string): string {
  const texto = erro instanceof Error ? `${erro.message}\n${erro.stack ?? ""}` : String(erro);
  return senha ? texto.split(senha).join("<senha omitida>") : texto;
}
