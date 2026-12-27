import { writeFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { navegadorLogado } from "./support/equipe-de-teste";

/**
 * Loja em modo de leitura (jornada J7 do G0-E2E), no navegador real: com a
 * assinatura cancelada, a dona e a recepção veem o aviso de modo de leitura, a
 * Agenda continua mostrando o agendamento e deixando encerrar o que já existe (provado no
 * banco em tests/sql/plano-vencido-encerra-o-que-existe.sql), mas abrir comanda avulsa é
 * recusado com frase (nunca erro cru). O caixa abre: devolver em dinheiro ao cliente
 * exige caixa aberto (20261124003397). O visitante do /agendar lê que a loja não está
 * recebendo agendamentos. O executor confere no banco que só o caixa da dona gravou (o
 * agendamento segue pendente; nenhuma comanda, nenhum agendamento novo).
 *
 * Fixture: tests/e2e/fixtures/loja-somente-leitura.sql. Executor:
 * scripts/e2e/loja-somente-leitura-banco-local.sh.
 */

// sem trace nem captura de tela: o login digita a senha e as chamadas seguintes levam
// o token de sessão; um trace guardaria os dois
test.use({ trace: "off", screenshot: "off" });

test.skip(
  !process.env.E2E_LEITURA_TOKEN,
  "roda só por scripts/e2e/loja-somente-leitura-banco-local.sh",
);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "um fluxo só, no desktop");
});

const TOKEN = process.env.E2E_LEITURA_TOKEN ?? "";
const LOJA = `CI E2E Leitura ${TOKEN}`;
const CLIENTE = "Cliente E2E Leitura";
// o texto único da área da loja para o modo de leitura (src/lib/comum/mensagem-de-erro.ts)
const AVISO =
  "O plano precisa ser regularizado pela dona. Até lá, só dá para encerrar o que já existe.";

test.beforeAll(() => {
  assertMutableE2ETarget("loja em modo de leitura");
  requireE2EEnv("E2E_LEITURA_TOKEN");
  requireE2EEnv("E2E_LEITURA_AMANHA");
  requireE2EEnv("E2E_LEITURA_SENHA");
  requireE2EEnv("E2E_LEITURA_MARCA");
});

/** O primeiro aviso (toast) que aparecer depois da ação, já sem espaços nas pontas. */
async function avisoDepois(page: Page, acao: () => Promise<void>): Promise<string> {
  const avisos = page.locator("[data-sonner-toast]");
  const antes = await avisos.count();
  await acao();
  await expect(avisos).toHaveCount(antes + 1, { timeout: 30_000 });
  return (await avisos.last().locator("[data-title]").innerText()).trim();
}

/** A dona ou a recepção: lê a loja, e começar atendimento novo é recusado com frase. */
async function equipeLeSemComecarNada(page: Page) {
  const amanha = requireE2EEnv("E2E_LEITURA_AMANHA");
  // o painel é da loja desta execução (o nome leva o token) e avisa o modo de leitura
  await expect(page.getByText(LOJA).filter({ visible: true }).first()).toBeVisible({
    timeout: 60_000,
  });
  await expect(
    page.getByRole("status").filter({ hasText: "Sua conta está em modo de leitura" }).first(),
  ).toBeVisible({ timeout: 30_000 });

  // a Agenda continua lendo, com o botão de confirmar o que já estava marcado
  await page.goto("/admin/agenda");
  await page.getByLabel("Data").fill(amanha);
  await page.getByRole("tab", { name: "Por situação", exact: true }).click();
  // o botão diz de quem é o agendamento: um só, o desta loja
  const confirmar = page.getByRole("button", {
    name: `Confirmar agendamento de ${CLIENTE} às 10:00`,
    exact: true,
  });
  await expect(confirmar).toHaveCount(1, { timeout: 30_000 });
  // o cartão do atendimento (data-atendimento) que tem esse botão
  const id = await confirmar
    .locator("xpath=ancestor::*[@data-atendimento][1]")
    .getAttribute("data-atendimento");
  expect(id, "o botão Confirmar devia estar dentro do cartão do atendimento").toBeTruthy();
  const cartao = page.locator(`[data-atendimento="${id}"]`);
  await expect(cartao).toHaveAccessibleName(`10:00, ${CLIENTE}, Aguardando`);

  // abrir comanda é recusado com o mesmo texto único do modo de leitura (a2a1c287)
  await page.goto("/admin/comandas");
  expect(
    await avisoDepois(page, () => page.getByRole("button", { name: /Nova comanda/ }).click()),
  ).toBe(AVISO);
}

/** Com o plano só vencido o caixa abre: sem ele não se devolve dinheiro ao cliente. */
async function donaAbreOCaixa(page: Page) {
  await page.goto("/admin/caixa");
  await page.getByRole("button", { name: "Abrir caixa" }).click();
  const dialogo = page.getByRole("dialog", { name: "Abrir caixa" });
  await dialogo.getByLabel("Valor de abertura (R$)").fill("100,00");
  expect(
    await avisoDepois(page, () =>
      dialogo.getByRole("button", { name: "Abrir", exact: true }).click(),
    ),
  ).toBe("Caixa aberto");
  await caixaEstaAberto(page);
}

async function caixaEstaAberto(page: Page) {
  await page.goto("/admin/caixa");
  await expect(page.getByRole("button", { name: "Fechar caixa", exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("button", { name: "Abrir caixa" })).toHaveCount(0);
}

test("loja só leitura: a equipe lê e só abre o caixa, o visitante não agenda", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const senha = requireE2EEnv("E2E_LEITURA_SENHA");
  for (const [papel, email] of [
    ["Dono", "e2e-leitura-dona@teste.invalid"],
    ["Recepção", "e2e-leitura-recepcao@teste.invalid"],
  ] as const) {
    const { contexto, page } = await navegadorLogado(browser, {
      email,
      senha,
      contexto: new RegExp(`${LOJA} \\(${papel}\\)`),
    });
    try {
      await equipeLeSemComecarNada(page);
      if (papel === "Dono") await donaAbreOCaixa(page);
      else await caixaEstaAberto(page);
    } finally {
      await contexto.close();
    }
  }

  // o visitante do /agendar lê que a loja não recebe agendamentos, sem formulário
  const visitante = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    timezoneId: "America/Sao_Paulo",
    locale: "pt-BR",
  });
  try {
    const vitrine = await visitante.newPage();
    await vitrine.goto("/agendar/e2e-loja-somente-leitura");
    await expect(vitrine.getByRole("heading", { level: 1 })).toHaveText(
      "Agendamento indisponível",
      { timeout: 60_000 },
    );
    await expect(
      vitrine.getByText("Esta empresa ainda não está recebendo agendamentos online."),
    ).toBeVisible();
    await expect(vitrine.getByText("Corte E2E Leitura")).toHaveCount(0);
    // o fluxo inteiro rodou: o executor só aceita o banco com esta marca
    writeFileSync(requireE2EEnv("E2E_LEITURA_MARCA"), TOKEN);
  } finally {
    await visitante.close();
  }
});
