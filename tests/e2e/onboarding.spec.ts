import { test, expect } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Alguém abre o site, cria a conta e sai com a barbearia funcionando.
 *
 * Este era o caminho que não existia. A tela de login diz "Cadastre sua
 * barbearia para começar" e o cadastro criava só a conta, com papéis
 * `user, customer`. O formulário de criação de loja mora em
 * `/admin/configuracoes`, atrás do guard do `/admin`, que exige papel de admin
 * — papel que só se ganha TENDO uma loja. A pessoa caía em `/app`, a área do
 * cliente, e não havia porta nenhuma. Na prática o produto dependia de alguém
 * com `super_admin` criar cada loja à mão.
 *
 * A régua é a mesma de sempre: não basta a tela abrir. Depois de criar, a loja
 * precisa existir no banco — provado aqui pela página pública `/b/<slug>`, que
 * é servida por SSR e só responde 200 para loja que existe de verdade.
 */

test.setTimeout(120_000);
test.describe.configure({ mode: "serial" });

/** E-mail e slug novos a cada execução: cadastro é irreversível por natureza. */
function identidade() {
  const n = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  return { email: `dono-${n}@dz23.test`, slug: `barbearia-${n}` };
}

test("cadastro pelo site cria a conta E a barbearia", async ({ page }) => {
  assertMutableE2ETarget("new owner onboarding");
  const password = requireE2EEnv("E2E_NEW_USER_PASSWORD");
  const { email, slug } = identidade();

  await page.goto("/login");
  await page.getByRole("button", { name: /cadastre sua barbearia/i }).click();
  await page
    .getByLabel(/e-?mail/i)
    .first()
    .fill(email);
  await page.getByLabel(/senha/i).first().fill(password);
  await page.getByRole("button", { name: /criar conta/i }).click();

  // Sem a correção, aqui a pessoa vai parar em /app (ou /escolher-contexto) e
  // acabou — não existe caminho para o painel.
  await expect(page).toHaveURL(/\/comecar/, { timeout: 30_000 });

  await page.getByTestId("comecar-nome").fill("Barbearia do Teste E2E");
  await page.getByTestId("comecar-slug").fill(slug);
  await page.getByTestId("comecar-criar").click();

  // Termina NO PAINEL. Antes da quest243 o dono chegava aqui e era devolvido
  // para /app, porque nada escrevia em user_roles.
  await expect(page).toHaveURL(/\/admin/, { timeout: 40_000 });
  await expect(page.getByText(/Barbearia do Teste E2E/i).first()).toBeVisible({ timeout: 30_000 });

  // E a loja existe de verdade: a página pública é SSR e só responde 200 para
  // loja que está no banco.
  const publica = await page.request.get(`/b/${slug}`);
  expect(publica.status()).toBe(200);
  expect(await publica.text()).toContain("Barbearia do Teste E2E");
});

test("quem já tem barbearia não é levado de novo para /comecar", async ({ page }) => {
  assertMutableE2ETarget("existing owner onboarding guard");
  const email = requireE2EEnv("E2E_EMAIL");
  const password = requireE2EEnv("E2E_PASSWORD");
  // Reentrar em /comecar com loja criada convidaria a duplicar a barbearia sem
  // querer — e loja duplicada é dado sujo que ninguém desfaz sozinho.
  await page.goto("/login");
  await page
    .getByLabel(/e-?mail/i)
    .first()
    .fill(email);
  await page.getByLabel(/senha/i).first().fill(password);
  await page
    .getByRole("button", { name: /^entrar$/i })
    .first()
    .click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 25_000 });

  await page.goto("/comecar");
  await expect(page).toHaveURL(/\/admin/, { timeout: 30_000 });
});
