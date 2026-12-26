/**
 * R111 — minhas passkeys, no navegador de verdade (autenticador virtual do
 * Chromium pelo CDP), em 390 px e só pelo teclado:
 *   1. cliente comum entra por e-mail e senha e abre o Perfil: cartão vazio;
 *   2. cadastra a passkey deste aparelho com um nome e o código do e-mail
 *      (código errado antes: recusado; depois, o código antigo: recusado);
 *   3. sai e entra de novo pela passkey (ela funciona);
 *   4. remove a passkey (última: o aviso explica como entrar pelo e-mail);
 *   5. sai e tenta entrar pela passkey: recusado, continua no /login.
 * Rodar só por scripts/e2e/passkeys-banco-local.sh (cria e apaga o cliente).
 */
import { expect, test, type Page } from "@playwright/test";

import { entrar } from "./support/equipe-de-teste";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

test.use({ viewport: { width: 390, height: 844 } });

async function sair(page: Page) {
  await page.evaluate(() => window.localStorage.clear());
  await page.context().clearCookies();
}

/** Último código que o receptor SMTP de teste recebeu para o e-mail (espera até 30 s). */
async function codigoDoEmail(email: string, diferenteDe?: string): Promise<string> {
  const base = requireE2EEnv("E2E_SMTP_URL");
  for (let i = 0; i < 30; i++) {
    const r = await fetch(`${base}/ultimo?para=${encodeURIComponent(email)}`);
    if (r.ok) {
      const { codigo } = (await r.json()) as { codigo: string };
      if (codigo && codigo !== diferenteDe) return codigo;
    }
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  throw new Error("o código não chegou no e-mail de teste");
}

async function semRolagemLateral(page: Page) {
  const larguras = await page.evaluate(() => ({
    rolagem: document.documentElement.scrollWidth,
    tela: window.innerWidth,
  }));
  expect(larguras.rolagem).toBeLessThanOrEqual(larguras.tela);
}

/** Tab até o elemento ficar focado (máx. 60 passos): prova que o teclado chega lá. */
async function tabAte(page: Page, alvo: ReturnType<Page["getByRole"]>) {
  for (let i = 0; i < 60; i++) {
    if (await alvo.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("o teclado não chegou ao elemento");
}

test("passkey: cadastrar, entrar, remover e deixar de entrar (390 px, teclado)", async ({
  page,
}) => {
  test.setTimeout(420_000);
  assertMutableE2ETarget("passkeys");
  const email = requireE2EEnv("E2E_PASSKEYS_EMAIL");
  const senha = requireE2EEnv("E2E_PASSKEYS_SENHA");

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  // 1. entra e abre o perfil
  await entrar(page, email, senha, /minha conta/i);
  await page.goto("/app/perfil");
  await expect(page.getByText("Você ainda não tem nenhuma passkey.")).toBeVisible({
    timeout: 60_000,
  });
  await semRolagemLateral(page);

  // 2. cadastra pelo teclado
  const adicionar = page.getByRole("button", { name: "Adicionar passkey neste aparelho" });
  await tabAte(page, adicionar);
  await page.keyboard.press("Enter");
  const dialogo = page.getByRole("dialog", { name: "Adicionar passkey neste aparelho" });
  await expect(dialogo).toBeVisible();
  const campo = dialogo.getByLabel("Nome do aparelho");
  await expect(campo).toBeFocused();
  await campo.fill("Celular do teste e2e");
  await page.keyboard.press("Enter"); // Enviar código
  const campoCodigo = dialogo.getByLabel("Código do e-mail");
  await expect(campoCodigo).toBeFocused({ timeout: 30_000 });
  const codigo = await codigoDoEmail(email);
  // código errado: recusado, sem cerimônia
  await campoCodigo.fill(codigo === "000000" ? "111111" : "000000");
  await page.keyboard.press("Enter");
  // a conferência passa pelo GoTrue: com a máquina carregada leva mais de 5 s
  await expect(dialogo.getByRole("alert")).toContainText("Código errado ou vencido", {
    timeout: 30_000,
  });
  // o código do e-mail: cadastra
  await campoCodigo.fill(codigo);
  await page.keyboard.press("Enter");
  await expect(dialogo).toBeHidden({ timeout: 30_000 });
  const lista = page.getByRole("list", { name: "Suas passkeys" });
  await expect(lista.getByText("Celular do teste e2e")).toBeVisible();
  await expect(lista.getByText(/Nunca usada/)).toBeVisible();
  await semRolagemLateral(page);

  // o código já usado não serve de novo (o pedido novo também o invalida)
  await adicionar.click();
  await expect(dialogo).toBeVisible();
  await dialogo.getByLabel("Nome do aparelho").fill("Segundo aparelho");
  await page.keyboard.press("Enter");
  // o GoTrue só manda um e-mail por conta a cada 60 s: a tela avisa, sem campo de código
  await expect(dialogo.getByRole("alert")).toContainText("Você pediu muitos códigos", {
    timeout: 30_000,
  });
  await expect(campoCodigo).toHaveCount(0);
  await page.waitForTimeout(61_000);
  await dialogo.getByRole("button", { name: "Enviar código" }).click();
  await expect(campoCodigo).toBeFocused({ timeout: 30_000 });
  await codigoDoEmail(email, codigo);
  await campoCodigo.fill(codigo);
  await page.keyboard.press("Enter");
  // a conferência passa pelo GoTrue: com a máquina carregada leva mais de 5 s
  await expect(dialogo.getByRole("alert")).toContainText("Código errado ou vencido", {
    timeout: 30_000,
  });
  await page.keyboard.press("Escape");
  await expect(dialogo).toBeHidden();
  await expect(lista.getByRole("listitem")).toHaveCount(1);

  // 3. sai e entra pela passkey
  await sair(page);
  await page.goto("/login");
  const botaoPasskey = page.getByRole("button", { name: /^(Biometria|Passkey)$/ });
  await expect(botaoPasskey).toBeEnabled({ timeout: 60_000 });
  await botaoPasskey.click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
  await page.goto("/app/perfil");
  await expect(lista.getByText(/Último uso em/)).toBeVisible({ timeout: 60_000 });

  // 4. remove pelo teclado; é a última: o aviso fala do e-mail mascarado
  const remover = page.getByRole("button", { name: "Remover a passkey Celular do teste e2e" });
  await tabAte(page, remover);
  await page.keyboard.press("Enter");
  const confirmar = page.getByRole("alertdialog");
  await expect(confirmar).toContainText("Esta é sua última passkey");
  await expect(confirmar).toContainText("e2***@teste.invalid");
  const botaoRemover = confirmar.getByRole("button", { name: "Remover", exact: true });
  await tabAte(page, botaoRemover);
  await page.keyboard.press("Enter");
  await expect(confirmar).toBeHidden({ timeout: 30_000 });
  await expect(page.getByText("Você ainda não tem nenhuma passkey.")).toBeVisible();

  // 5. a passkey removida não entra mais
  await sair(page);
  await page.goto("/login");
  await expect(botaoPasskey).toBeEnabled({ timeout: 60_000 });
  await botaoPasskey.click();
  await page.waitForTimeout(3_000);
  await expect(page).toHaveURL(/\/login/);
});
