import { writeFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { navegadorLogado } from "./support/equipe-de-teste";

/**
 * Conciliação de telefones (R40 e R032), no navegador real: a aba "Possíveis
 * duplicadas" do painel de Clientes é da equipe da loja. A recepção vê o aviso, a aba
 * e os dois grupos, sem o botão de corrigir o telefone; a dona vê os dois grupos abertos (duas fichas com o mesmo número e uma
 * com número fora do padrão), tem o número fora do padrão e o da titular recusados
 * com frase e, com um número novo, o grupo some da lista e a aba passa a "(1)". O
 * executor confere no banco que só essa correção gravou (a irmã com o número novo e
 * sem a marca, o grupo fechado pela dona, o resto intacto).
 *
 * Fixture: tests/e2e/fixtures/conciliacao-de-telefones.sql. Executor:
 * scripts/e2e/conciliacao-de-telefones-banco-local.sh.
 */

// sem trace nem captura de tela: o login digita a senha e as chamadas seguintes levam
// o token de sessão; um trace guardaria os dois
test.use({ trace: "off", screenshot: "off" });

test.skip(
  !process.env.E2E_CONCILIACAO_TOKEN,
  "roda só por scripts/e2e/conciliacao-de-telefones-banco-local.sh",
);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "um fluxo só, no desktop");
});

const TOKEN = process.env.E2E_CONCILIACAO_TOKEN ?? "";
const LOJA = `CI E2E Conciliação ${TOKEN}`;
const TITULAR = "E2E Titular";
const IRMA = "E2E Irmã";
const INVALIDA = "E2E Inválida";
// o número novo da irmã; o executor espera a forma canônica "11922220099" no banco
const NUMERO_NOVO = "(11) 92222-0099";

test.beforeAll(() => {
  assertMutableE2ETarget("conciliação de telefones");
  requireE2EEnv("E2E_CONCILIACAO_TOKEN");
  requireE2EEnv("E2E_CONCILIACAO_SENHA");
  requireE2EEnv("E2E_CONCILIACAO_MARCA");
});

/** O painel de Clientes da loja desta execução, com a lista já carregada. */
async function abrirClientes(page: Page) {
  await expect(page.getByText(LOJA).filter({ visible: true }).first()).toBeVisible({
    timeout: 60_000,
  });
  await page.goto("/admin/clientes");
  await expect(page.getByText(INVALIDA).first()).toBeVisible({ timeout: 60_000 });
}

test("conciliação: a gestão corrige o telefone e o grupo some; a recepção só vê", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const senha = requireE2EEnv("E2E_CONCILIACAO_SENHA");

  // a recepção vê o aviso e a aba com os grupos, mas o botão de corrigir não existe para ela
  const recepcao = await navegadorLogado(browser, {
    email: "e2e-conciliacao-recepcao@teste.invalid",
    senha,
    contexto: new RegExp(`${LOJA} \\(Recepção\\)`),
  });
  try {
    await abrirClientes(recepcao.page);
    // a ficha fora do padrão aparece com o selo, só para ler
    await expect(recepcao.page.getByText("Telefone inválido").first()).toBeVisible();
    const aviso = recepcao.page.getByTestId("aviso-duplicadas");
    await expect(aviso).toContainText("2 grupos de possíveis fichas duplicadas para conferir.", {
      timeout: 30_000,
    });
    await expect(recepcao.page.getByRole("button", { name: "Sumiram" })).toHaveCount(0);
    await aviso.getByRole("button", { name: "Ver possíveis duplicadas" }).click();
    await expect(recepcao.page.getByTestId("grupo-duplicado")).toHaveCount(2, { timeout: 30_000 });
    await expect(recepcao.page.getByRole("button", { name: /Corrigir telefone/ })).toHaveCount(0);
  } finally {
    await recepcao.contexto.close();
  }

  // a dona: dois grupos abertos; corrige a irmã e o grupo das duas some
  const dona = await navegadorLogado(browser, {
    email: "e2e-conciliacao-dona@teste.invalid",
    senha,
    contexto: new RegExp(`${LOJA} \\(Dono\\)`),
  });
  try {
    const page = dona.page;
    await abrirClientes(page);
    await page.getByRole("button", { name: "Possíveis duplicadas (2)" }).click();
    const grupos = page.getByTestId("grupo-duplicado");
    await expect(grupos).toHaveCount(2, { timeout: 30_000 });
    const duplicada = grupos.filter({ hasText: "Fichas com o mesmo telefone" });
    await expect(duplicada).toHaveCount(1);
    await expect(duplicada).toContainText(TITULAR);
    await expect(duplicada).toContainText(IRMA);
    const fora = grupos.filter({ hasText: "Telefone fora do padrão" });
    await expect(fora).toHaveCount(1);
    await expect(fora).toContainText(INVALIDA);

    await duplicada.getByRole("button", { name: `Corrigir telefone de ${IRMA}` }).click();
    const dialogo = page.getByRole("dialog", { name: "Corrigir telefone" });
    const campo = dialogo.getByLabel("Telefone certo");
    const salvar = dialogo.getByRole("button", { name: "Salvar telefone" });

    // número fora do padrão: a frase da tela, sem ir ao banco
    await campo.fill("123");
    await salvar.click();
    await expect(dialogo.getByRole("alert")).toHaveText("Use um telefone do Brasil com DDD.");
    // o número da titular: o banco recusa e a tela diz que já é de outra ficha
    await campo.fill("(11) 92222-0001");
    await salvar.click();
    await expect(dialogo.getByRole("alert")).toHaveText(
      "Esse número já é de outra ficha deste estabelecimento.",
      { timeout: 30_000 },
    );
    await expect(grupos).toHaveCount(2);

    // o número novo: grava, o diálogo fecha e o grupo das duas fichas sai da lista
    await campo.fill(NUMERO_NOVO);
    await salvar.click();
    await expect(dialogo).toHaveCount(0, { timeout: 30_000 });
    await expect(grupos).toHaveCount(1, { timeout: 30_000 });
    await expect(grupos.first()).toContainText("Telefone fora do padrão");
    await expect(page.getByRole("button", { name: "Possíveis duplicadas (1)" })).toBeVisible();
    await expect(page.getByText(IRMA)).toHaveCount(0);

    // o fluxo inteiro rodou: o executor só aceita a conferência do banco com esta marca
    writeFileSync(requireE2EEnv("E2E_CONCILIACAO_MARCA"), TOKEN);
  } finally {
    await dona.contexto.close();
  }
});
