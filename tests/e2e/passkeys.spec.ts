/**
 * Chaves de acesso e segundo fator, no navegador de verdade (autenticador virtual do Chromium pelo CDP), em 390 px:
 *   1. cliente comum entra por e-mail e senha e abre o Perfil: cartão vazio;
 *   2. cria a chave deste aparelho, só pelo teclado, com o código do e-mail (código errado antes: recusado);
 *   3. sai e entra pela chave;
 *   4. liga o aplicativo autenticador e guarda os códigos de recuperação;
 *   5. a senha sozinha não entra mais: a tela pede o código, recusa o errado e aceita o certo;
 *   6. a chave entra direto, sem o segundo código;
 *   7. o código de recuperação entra e NÃO desliga nada; só a resposta "Perdi" desliga;
 *   8. remove a chave (a última: o aviso explica como entrar pelo e-mail) e ela deixa de entrar.
 * Rodar só por scripts/e2e/passkeys-banco-local.sh (cria e apaga o cliente).
 */
import { expect, test, type Page } from "@playwright/test";

import { conferirAxe } from "./support/axe";
import { vigiarScriptsBloqueados } from "./support/csp";
import { entrar, injetarSessao } from "./support/equipe-de-teste";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { codigoTotp, msAteTrocar } from "./support/totp";

test.use({ viewport: { width: 390, height: 844 } });

async function sair(page: Page) {
  await page.evaluate(() => window.localStorage.clear());
  await page.context().clearCookies();
}

/** Lê o último código: do receptor de teste (PC) ou do coletor de e-mails da CLI do Supabase (CI). */
async function ultimoCodigo(email: string): Promise<string | null> {
  const coletor = process.env.E2E_MAILPIT_URL;
  if (!coletor) {
    const base = requireE2EEnv("E2E_SMTP_URL");
    const r = await fetch(`${base}/ultimo?para=${encodeURIComponent(email)}`);
    return r.ok ? ((await r.json()) as { codigo: string }).codigo : null;
  }
  const lista = await fetch(
    `${coletor}/api/v1/search?limit=1&query=${encodeURIComponent(`to:"${email}"`)}`,
  );
  const [mensagem] = ((await lista.json()) as { messages: Array<{ ID: string }> }).messages;
  if (!mensagem) return null;
  const corpo = await fetch(`${coletor}/api/v1/message/${mensagem.ID}`);
  const { HTML } = (await corpo.json()) as { HTML: string };
  return />\s*(\d{6})\s*</.exec(HTML)?.[1] ?? null;
}

async function codigoDoEmail(email: string): Promise<string> {
  for (let i = 0; i < 30; i++) {
    const codigo = await ultimoCodigo(email);
    if (codigo) return codigo;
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

/** Código do aplicativo, com tempo de sobra para o envio. */
async function totp(page: Page, segredo: string) {
  if (msAteTrocar() < 5_000) await page.waitForTimeout(msAteTrocar() + 500);
  return codigoTotp(segredo);
}

/** Entra só com e-mail e senha e pede o Perfil, sem passar pelo segundo fator. */
async function comSenha(page: Page, email: string, senha: string) {
  await sair(page);
  await injetarSessao(page, email, senha);
  await page.goto("/app/perfil");
}

async function recuperar(page: Page, codigo: string) {
  await page
    .getByRole("button", { name: "Usar um código de recuperação" })
    .click({ timeout: 60_000 });
  await page.getByLabel("Código de recuperação").fill(codigo.toLowerCase());
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Perdeu o aparelho?" })).toBeVisible({
    timeout: 30_000,
  });
}

test("chave de acesso e segundo fator: criar, entrar, recuperar e remover (390 px)", async ({
  page,
}) => {
  test.setTimeout(420_000);
  assertMutableE2ETarget("passkeys");
  const email = requireE2EEnv("E2E_PASSKEYS_EMAIL");
  const senha = requireE2EEnv("E2E_PASSKEYS_SENHA");

  await vigiarScriptsBloqueados(page.context());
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
  await expect(page.getByText("Você ainda não tem nenhuma chave de acesso.")).toBeVisible({
    timeout: 60_000,
  });
  await semRolagemLateral(page);

  // 2. cadastra pelo teclado
  const adicionar = page.getByRole("button", { name: "Adicionar nova chave de acesso" });
  await tabAte(page, adicionar);
  await page.keyboard.press("Enter");
  const dialogo = page.getByRole("dialog", { name: "Adicionar nova chave de acesso" });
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
  const lista = page.getByRole("list", { name: "Suas chaves de acesso" });
  await expect(lista.getByText("Celular do teste e2e")).toBeVisible();
  await expect(lista.getByText(/Nunca usada/)).toBeVisible();
  await semRolagemLateral(page);

  // 3. sai e entra pela chave
  await sair(page);
  await page.goto("/login");
  const botaoPasskey = page.getByRole("button", { name: "Entrar com chave de acesso" });
  await expect(botaoPasskey).toBeEnabled({ timeout: 60_000 });
  await botaoPasskey.click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
  await page.goto("/app/perfil");
  await expect(lista.getByText(/Último uso em/)).toBeVisible({ timeout: 60_000 });

  // 4. liga o aplicativo autenticador e guarda os códigos
  await page.getByRole("link", { name: "Usar aplicativo autenticador" }).click();
  await page.getByRole("button", { name: "Ativar o segundo fator" }).click({ timeout: 60_000 });
  const segredo = (await page.locator("code").innerText({ timeout: 60_000 })).trim();
  await page.getByLabel("Código do aplicativo").fill(await totp(page, segredo));
  await page.getByRole("button", { name: "Ativar e entrar" }).click();
  await expect(page.getByRole("heading", { name: "Segundo fator ligado" })).toBeVisible({
    timeout: 60_000,
  });
  await page.getByRole("button", { name: "Gerar códigos" }).click();
  const codigos = page.getByRole("list", { name: "Códigos de recuperação" }).getByRole("listitem");
  await expect(codigos).toHaveCount(10, { timeout: 30_000 });
  const [primeiro, segundo] = await codigos.allInnerTexts();
  await semRolagemLateral(page);
  await page.getByRole("button", { name: "Já guardei" }).click();
  await expect(codigos).toHaveCount(0);

  // 5. a senha sozinha não entra mais
  const confirme = page.getByRole("heading", { level: 1, name: "Confirme que é você" });
  const alerta = page.getByRole("alert");
  const campoDoFator = page.getByLabel("Código", { exact: true });
  const enviar = page.getByRole("button", { name: "Entrar", exact: true });
  await comSenha(page, email, senha);
  await expect(confirme).toBeVisible({ timeout: 60_000 });
  // aberta de novo pelo endereço, a tela continua pedindo o código
  await page.goto("/auth/segundo-fator");
  await expect(confirme).toBeVisible({ timeout: 60_000 });
  await expect(campoDoFator).toBeFocused();
  await conferirAxe(page, "segundo fator na entrada");
  await semRolagemLateral(page);
  const certo = await totp(page, segredo);
  await campoDoFator.fill(certo.slice(0, 5) + String((Number(certo[5]) + 1) % 10));
  await enviar.click();
  await expect(alerta).toBeVisible({ timeout: 30_000 });
  await campoDoFator.fill(await totp(page, segredo));
  await enviar.click();
  await expect(confirme).toBeHidden({ timeout: 60_000 });
  await page.goto("/app/perfil");
  await expect(page.getByRole("heading", { level: 1, name: "Perfil" })).toBeVisible({
    timeout: 60_000,
  });

  // 6. a chave vale pelos dois fatores
  await sair(page);
  await page.goto("/login");
  await expect(botaoPasskey).toBeEnabled({ timeout: 60_000 });
  await botaoPasskey.click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
  await page.goto("/app/perfil");
  await expect(page.getByText(/você digita o código do aplicativo autenticador/)).toBeVisible({
    timeout: 60_000,
  });

  // 7. o código de recuperação entra sem desligar nada; "Perdi" desliga
  await comSenha(page, email, senha);
  await recuperar(page, primeiro!);
  await page.getByRole("button", { name: "Não perdi, só entrar" }).click();
  await expect(page.getByText(/Você tem 9 códigos/)).toBeVisible({ timeout: 60_000 });
  await comSenha(page, email, senha);
  await recuperar(page, segundo!);
  await page.getByRole("button", { name: "Perdi, desligar o segundo fator" }).click();
  await expect(page.getByText(/Está desligado/)).toBeVisible({ timeout: 60_000 });

  // 8. remove pelo teclado; é a última: o aviso fala do e-mail mascarado
  const remover = page.getByRole("button", {
    name: "Remover a chave de acesso Celular do teste e2e",
  });
  await tabAte(page, remover);
  await page.keyboard.press("Enter");
  const confirmar = page.getByRole("alertdialog");
  await expect(confirmar).toContainText("Esta é sua última chave de acesso");
  await expect(confirmar).toContainText("e2***@teste.invalid");
  const botaoRemover = confirmar.getByRole("button", { name: "Remover", exact: true });
  await tabAte(page, botaoRemover);
  await page.keyboard.press("Enter");
  await expect(confirmar).toBeHidden({ timeout: 30_000 });
  // a janela fecha antes de a lista voltar do servidor
  await expect(page.getByText("Você ainda não tem nenhuma chave de acesso.")).toBeVisible({
    timeout: 30_000,
  });

  // a chave removida não entra mais
  await sair(page);
  await page.goto("/login");
  await expect(botaoPasskey).toBeEnabled({ timeout: 60_000 });
  await botaoPasskey.click();
  await page.waitForTimeout(3_000);
  await expect(page).toHaveURL(/\/login/);
});
