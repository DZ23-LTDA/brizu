import { test, expect } from "@playwright/test";
import { enviarEApagarSenha, preencherSemRastro } from "./support/equipe-de-teste";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

// o arquivo roda SEM trace: o cadastro digita a senha no próprio formulário (o
// Playwright só aceita trace no topo do arquivo; o teste de quem já tem
// barbearia, que entra pela API, mora em onboarding-dono.spec.ts, com trace)
test.use({ trace: "off" });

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
 * precisa existir no banco — provado aqui pelo painel do dono, que a lê de lá.
 * Preencher o assistente e publicar a loja não é deste teste.
 */

test.setTimeout(120_000);
test.describe.configure({ mode: "serial" });

/** E-mail e slug novos a cada execução: cadastro é irreversível por natureza. */
function identidade() {
  const n = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  return { email: `dono-${n}@dz23.test`, slug: `barbearia-${n}` };
}

// Este teste é do PRÓPRIO formulário de cadastro: ele tem de digitar a senha.
// Para ela não ir para o trace nem para o relatório, o arquivo roda sem trace e o campo é
// preenchido sem fill() (preencherSemRastro: o título da ação não leva o valor).
test.describe("cadastro pelo site", () => {
  test("cadastro pelo site cria a conta E a barbearia", async ({ page }) => {
    assertMutableE2ETarget("new owner onboarding");
    const password = requireE2EEnv("E2E_NEW_USER_PASSWORD");
    const { email, slug } = identidade();

    await page.goto("/login");
    await page.getByRole("button", { name: /cadastre sua empresa/i }).click();
    await page
      .getByLabel(/e-?mail/i)
      .first()
      .fill(email);
    await preencherSemRastro(page.getByLabel(/senha/i).first(), password);
    // a senha sai da tela assim que o Auth responde (antes das conferências abaixo)
    await enviarEApagarSenha(
      page,
      () => page.getByRole("button", { name: /criar conta/i }).click(),
      /\/auth\/v1\/signup/,
    );

    // Sem a correção, aqui a pessoa vai parar em /app (ou /escolher-contexto) e
    // acabou — não existe caminho para o painel.
    await expect(page).toHaveURL(/\/comecar/, { timeout: 30_000 });

    await page
      .getByTestId("comecar-ramos")
      .getByRole("checkbox", { name: /^barbearia/i })
      .check();
    await page.getByTestId("comecar-nome").fill("Barbearia do Teste E2E");
    await page.getByTestId("comecar-slug").fill(slug);
    await page.getByTestId("comecar-criar").click();

    // as três perguntas respondidas: o painel abre com os passos na ordem das respostas
    for (const [pergunta, resposta] of [
      ["Como você agenda hoje?", "Outro sistema"],
      ["Qual é o seu maior problema?", "Faltas"],
      ["Quantas pessoas atendem?", "De 2 a 5"],
    ]) {
      const grupo = page.getByRole("group", { name: pergunta });
      await grupo.getByText(resposta, { exact: true }).click({ timeout: 40_000 });
      await expect(grupo.getByRole("radio", { name: resposta, exact: true })).toBeChecked();
    }
    await page.getByRole("button", { name: "Continuar", exact: true }).click();

    // Criada a empresa, o assistente recebe o dono, e o painel já é dele. Antes da
    // quest243 ele era devolvido para /app, porque nada escrevia em user_roles.
    await expect(page).toHaveURL(/\/configurar/, { timeout: 40_000 });
    await expect(page.getByRole("list", { name: "Passos" })).toBeVisible({ timeout: 30_000 });
    await page.goto("/admin");
    await expect(page.getByText(/Barbearia do Teste E2E/i).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(page).toHaveURL(/\/admin/);
    await expect(
      page.getByRole("region", { name: "Comece por aqui" }).getByRole("link"),
    ).toHaveText(
      [
        /^Trazer a lista de clientes/,
        /^Pedir um sinal por Pix/,
        /^Conferir os lembretes/,
        /^Cadastrar quem atende/,
      ],
      { timeout: 30_000 },
    );

    // Criada não é publicada: até aqui a página pública não abre para ninguém.
    const publica = await page.request.get(`/b/${slug}`);
    expect(publica.status()).toBe(404);
  });
});
