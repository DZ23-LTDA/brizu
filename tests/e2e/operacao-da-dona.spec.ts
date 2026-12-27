import { test, expect, type Page } from "@playwright/test";
import { navegadorLogado } from "./support/equipe-de-teste";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Operação da dona de ponta a ponta (jornada J3 do G0-E2E), no navegador real:
 * abre o caixa com R$ 100 de troco, confirma o agendamento pendente de hoje (Agenda,
 * "Por situação"), registra a chegada e conclui (Hoje), abre a comanda com o
 * serviço, fecha em dinheiro com R$ 5 de desconto (lançada no caixa) e fecha o
 * caixa conferindo o esperado: R$ 100 + R$ 45 = R$ 145.
 *
 * Fixture: tests/e2e/fixtures/operacao-da-dona.sql (loja, profissional, serviço de
 * R$ 50, cliente e o agendamento pendente de hoje, na hora atual). Executor:
 * scripts/e2e/operacao-da-dona-banco-local.sh, que confere no banco o estado exato
 * no fim (agendamento concluído com chegada, comanda fechada em dinheiro com total e
 * desconto, lançamento no caixa, caixa fechado sem diferença) e apaga tudo pelos IDs.
 *
 * Sem trace automático: o login usa a senha sorteada. O trace começa depois do
 * login e só é salvo quando o teste falha.
 */

test.use({ trace: "off" });

// só pelo executor (que aplica a fixture e confere o banco) e só no projeto desktop.
// Pular não vira falso verde: sem o teste, a conferência do executor reprova
test.skip(
  !process.env.E2E_OPERACAO_TOKEN,
  "roda só por scripts/e2e/operacao-da-dona-banco-local.sh",
);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "um fluxo só, no desktop");
});

const TOKEN = process.env.E2E_OPERACAO_TOKEN ?? "";
const LOJA = `CI E2E Operacao ${TOKEN}`;
const CLIENTE = "Cliente E2E Operacao";
// a hora cheia do agendamento de hoje, escolhida pelo executor (a hora atual na loja)
const HORA = process.env.E2E_OPERACAO_HORA ?? "";

test.beforeAll(() => {
  assertMutableE2ETarget("operação da dona: comanda e caixa");
  requireE2EEnv("E2E_OPERACAO_TOKEN");
  requireE2EEnv("E2E_OPERACAO_HORA");
});

async function abrirCaixa(page: Page) {
  await page.goto("/admin/caixa");
  await page.getByRole("button", { name: "Abrir caixa" }).click();
  const dialogo = page.getByRole("dialog", { name: "Abrir caixa" });
  await dialogo.getByLabel("Valor de abertura (R$)").fill("100,00");
  await dialogo.getByRole("button", { name: "Abrir", exact: true }).click();
  await expect(dialogo).toBeHidden({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Fechar caixa", exact: true })).toBeVisible({
    timeout: 30_000,
  });
}

async function confirmarNaAgenda(page: Page) {
  await page.goto("/admin/agenda");
  await page.getByRole("tab", { name: "Por situação", exact: true }).click();
  // o botão diz de quem é o agendamento, e o aviso diz de quem foi a confirmação
  const confirmar = page.getByRole("button", {
    name: `Confirmar agendamento de ${CLIENTE} às ${HORA}`,
    exact: true,
  });
  await expect(confirmar).toHaveCount(1, { timeout: 30_000 });
  // o cartão do atendimento (data-atendimento) que tem esse botão
  const id = await confirmar
    .locator("xpath=ancestor::*[@data-atendimento][1]")
    .getAttribute("data-atendimento");
  expect(id, "o botão Confirmar devia estar dentro do cartão do atendimento").toBeTruthy();
  const cartao = page.locator(`[data-atendimento="${id}"]`);
  await confirmar.click();
  await expect(
    page.getByText(`Agendamento de ${CLIENTE} confirmado`, { exact: true }).first(),
  ).toBeVisible({ timeout: 30_000 });
  // confirmado: o mesmo cartão continua na tela, sem o "Confirmar"
  await expect(cartao).toHaveAccessibleName(/, Confirmado$/, { timeout: 30_000 });
  await expect(confirmar).toHaveCount(0, { timeout: 30_000 });
}

async function receberEConcluir(page: Page) {
  await page.goto("/admin/hoje");
  await expect(page.getByRole("heading", { name: CLIENTE })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Chegou", exact: true }).click();
  await expect(page.getByText("Chegada registrada").first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Concluir", exact: true }).click();
  await expect(page.getByText(/Atendimento concluído/).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Concluir", exact: true })).toHaveCount(0);
}

async function cobrarNaComanda(page: Page) {
  // o atendimento já foi concluído (R$ 50 no livro): a comanda abre POR ELE, e o que ela cobrar
  // assume essa receita em vez de somar outra
  await page.goto("/admin/hoje");
  await page.getByRole("button", { name: `Abrir comanda de ${CLIENTE} às ${HORA}` }).click();
  await expect(page).toHaveURL(/\/admin\/comandas\?comanda=/, { timeout: 30_000 });
  // a comanda já nasce com o serviço, pelo preço combinado
  await expect(
    page.getByRole("button", { name: /^Remover Corte E2E Operacao da comanda$/ }),
  ).toBeVisible({ timeout: 30_000 });
  await page.locator("#comanda-pagamento").click();
  await page.getByRole("option", { name: "Dinheiro", exact: true }).click();
  await expect(page.locator("#comanda-pagamento")).toContainText("Dinheiro");
  await page.locator("#comanda-desconto").fill("5,00");
  // a prévia do fechamento já conta o item e o desconto: R$ 50 - R$ 5
  const fechar = page.getByRole("button", { name: /^Fechar comanda \(R\$\s*45,00\)$/ });
  await expect(fechar).toBeEnabled({ timeout: 30_000 });
  await fechar.click();
  // o servidor fecha, aplica o desconto e lança no caixa aberto, numa transação
  await expect(page.getByText(/lançada no caixa/).first()).toBeVisible({ timeout: 30_000 });

  // uma receita só: a da comanda (R$ 45), sem o "Atendimento concluído" de R$ 50
  await page.goto("/admin/financeiro");
  await expect(page.getByText(/^Comanda [0-9a-f]{8}/).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Atendimento concluído")).toHaveCount(0);
}

async function fecharCaixa(page: Page) {
  await page.goto("/admin/caixa");
  await page.getByRole("button", { name: "Fechar caixa", exact: true }).click();
  const dialogo = page.getByRole("dialog", { name: "Fechar caixa" });
  // troco de R$ 100 + a comanda em dinheiro de R$ 45 (R$ 50 menos R$ 5)
  // contagem às cegas: o campo vem vazio; o esperado só aparece depois de digitar
  await expect(dialogo.getByLabel("Valor conferido (R$)")).toHaveValue("");
  await expect(dialogo.getByText(/Esperado em caixa/)).toHaveCount(0);
  await dialogo.getByLabel("Valor conferido (R$)").fill("145,00");
  await dialogo.getByRole("button", { name: "Conferir" }).click();
  await expect(dialogo.getByText(/Esperado em caixa: R\$\s*145,00/)).toBeVisible({
    timeout: 30_000,
  });
  await dialogo.getByRole("button", { name: "Fechar caixa", exact: true }).click();
  await expect(dialogo).toBeHidden({ timeout: 30_000 });
}

test("a dona confirma, recebe, conclui, cobra na comanda e fecha o caixa conferido", async ({
  browser,
}) => {
  // cinco telas num caso só (caixa, agenda, hoje, comandas e caixa de novo)
  test.setTimeout(180_000);
  const { contexto, page } = await navegadorLogado(browser, {
    email: requireE2EEnv("E2E_OPERACAO_DONA_EMAIL"),
    senha: requireE2EEnv("E2E_OPERACAO_SENHA"),
    contexto: new RegExp(`${LOJA} \\(Dono\\)`),
    celular: false,
  });
  try {
    // o trace começa depois do login (que usa a senha) e cobre o resto
    await contexto.tracing.start({ screenshots: true, snapshots: true });
    try {
      // o painel tem de estar na loja desta execução (o nome leva o token)
      await expect(page.getByText(LOJA).filter({ visible: true }).first()).toBeVisible({
        timeout: 60_000,
      });
      await abrirCaixa(page);
      await confirmarNaAgenda(page);
      await receberEConcluir(page);
      await cobrarNaComanda(page);
      await fecharCaixa(page);
      await contexto.tracing.stop();
    } catch (erro) {
      await contexto.tracing
        .stop({ path: test.info().outputPath("trace.zip") })
        .catch(() => undefined);
      throw erro;
    }
  } finally {
    await contexto.close();
  }
});
