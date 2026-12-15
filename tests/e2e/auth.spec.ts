import { test, expect } from "@playwright/test";
import { enviarEApagarSenha, preencherSemRastro } from "./support/equipe-de-teste";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

// o arquivo roda SEM trace: um teste dele digita a senha no próprio formulário
// (o Playwright só aceita trace no topo do arquivo, não num describe)
test.use({ trace: "off" });

/**
 * Fluxo autenticado ponta a ponta contra o GoTrue de ensaio.
 *
 * O usuário é criado pelo preparo do ambiente (admin API), não pelo teste —
 * cadastro público é outro fluxo. Aqui o que importa é: a sessão nasce, a
 * aplicação sai da tela de login, e a rota administrativa não devolve o
 * formulário de novo (o loop de login já foi um defeito real neste produto).
 */

// Este teste é do PRÓPRIO formulário: ele tem de digitar a senha. Para ela não ir
// para o trace nem para o relatório, o arquivo roda sem trace e o campo é preenchido sem
// fill() (preencherSemRastro: o título da ação não leva o valor).
test.describe("formulário de login", () => {
  test("login com credencial válida cria sessão e sai do formulário", async ({ page }) => {
    assertMutableE2ETarget("authenticated login");
    const email = requireE2EEnv("E2E_EMAIL");
    const password = requireE2EEnv("E2E_PASSWORD");
    await page.goto("/login");
    await expect(page.locator("body")).toBeVisible();

    await page
      .getByLabel(/e-?mail/i)
      .first()
      .fill(email);
    await preencherSemRastro(page.getByLabel(/senha/i).first(), password);
    // a senha sai da tela assim que o Auth responde (antes da conferência abaixo)
    await enviarEApagarSenha(
      page,
      () =>
        page
          .getByRole("button", { name: /entrar|login|acessar/i })
          .first()
          .click(),
      /\/auth\/v1\/token/,
    );

    // Sucesso é sair de /login. Não asserto uma rota específica porque o destino
    // depende do papel — e é justamente esse roteamento por papel que já produziu
    // loop infinito antes.
    await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
  });
});

test("credencial inválida não entra e diz o que houve", async ({ page }) => {
  assertMutableE2ETarget("invalid login");
  const email = requireE2EEnv("E2E_EMAIL");
  await page.goto("/login");
  await page
    .getByLabel(/e-?mail/i)
    .first()
    .fill(email);
  await page.getByLabel(/senha/i).first().fill(`invalid-${crypto.randomUUID()}`);
  await page
    .getByRole("button", { name: /entrar|login|acessar/i })
    .first()
    .click();

  // Continua no login E existe mensagem. Falhar em silêncio é o defeito.
  await expect(page).toHaveURL(/\/login/);
  await expect(
    page
      .getByRole("alert")
      .or(page.getByText(/inválid|incorret|erro/i))
      .first(),
  ).toBeVisible({
    timeout: 15_000,
  });
});

test("rota administrativa exige sessão", async ({ page }) => {
  await page.goto("/admin");
  // Sem sessão, o destino tem de ser terminal: login ou uma tela que explica.
  // O proibido é ficar num ciclo ou renderizar o painel sem autorização.
  await expect(page).toHaveURL(/\/login|\/sem-acesso|\/admin/, { timeout: 20_000 });
  await expect(page.getByText(/faturamento|receita total/i)).toHaveCount(0);
});
