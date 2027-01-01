import { test, expect, type Browser, type Page } from "@playwright/test";
import { abrirAbaDaAgenda } from "./support/abas-da-agenda";
import { navegadorLogado } from "./support/equipe-de-teste";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Tela "Repetir" da Agenda (R021, fatia 4) no navegador real: a dona no desktop
 * (1280) e a recepção no celular (390) repetem um atendimento toda semana, 4
 * vezes, veem ANTES cada data com o que conflita (o banco decide), confirmam (ou
 * não) a data com compromisso no Google, criam e veem o resultado; ao fechar, a
 * agenda recarrega e o atendimento já é uma série (o "Repetir" some).
 *
 * Fixture: tests/e2e/fixtures/agenda-repetir.sql (dia-alvo + 7 livre, + 14
 * feriado, + 21 Google, + 28 ocupado). Executor:
 * scripts/e2e/agenda-repetir-banco-local.sh, que confere no banco o conjunto
 * exato do que foi gravado (as repetições, a marca da série, um push por série e
 * nenhum por repetição) e apaga tudo pelos IDs no fim.
 *
 * Sem trace automático: o login digita a senha sorteada, e o trace e o relatório
 * HTML guardariam o valor nos artefatos de falha. O trace começa depois do login
 * e só é salvo quando o teste falha.
 */

test.use({ trace: "off" });

// só pelo executor (que aplica a fixture e confere o banco) e só no projeto
// desktop: o spec monta o 1280 e o 390 sozinho. Pular não vira falso verde: sem
// os testes, a conferência do executor não acha as repetições e reprova
test.skip(!process.env.E2E_REPETIR_TOKEN, "roda só por scripts/e2e/agenda-repetir-banco-local.sh");
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "o spec cobre o 390 sozinho");
});

const TOKEN = process.env.E2E_REPETIR_TOKEN ?? "";
type Papel = "Dono" | "Recepção";

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  assertMutableE2ETarget("agenda: repetir atendimento");
  requireE2EEnv("E2E_REPETIR_TOKEN");
  requireE2EEnv("E2E_REPETIR_DIA");
});

/**
 * Roda `corpo` num navegador novo (sem cookies), com o tamanho de tela pedido, já
 * logado na loja da fixture (o nome leva o token: o contexto só existe se o app
 * lê ESTE banco). O trace começa depois do login (sem a senha) e vai para o
 * relatório só se o corpo falhar.
 */
async function comoEquipe(
  browser: Browser,
  papel: Papel,
  celular: boolean,
  corpo: (page: Page) => Promise<void>,
) {
  const { contexto, page } = await navegadorLogado(browser, {
    email: requireE2EEnv(
      papel === "Dono" ? "E2E_REPETIR_DONA_EMAIL" : "E2E_REPETIR_RECEPCAO_EMAIL",
    ),
    senha: requireE2EEnv("E2E_REPETIR_SENHA"),
    contexto: new RegExp(`CI E2E Repetir ${TOKEN} \\(${papel}\\)`),
    celular,
  });
  try {
    await contexto.tracing.start({ screenshots: true, snapshots: true });
    try {
      await corpo(page);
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
}

/**
 * Abre a Agenda no dia-alvo e o detalhe do atendimento de origem pedido (os dois
 * são do mesmo cliente no mesmo dia: o 1º cartão é o das 10:00, o 2º o das
 * 15:00), conferindo o horário no detalhe.
 */
async function abrirDetalhe(page: Page, hora: "10:00" | "15:00") {
  await page.goto("/admin/agenda");
  await expect(page).toHaveURL((url) => url.pathname === "/admin/agenda");
  await abrirAbaDaAgenda(page, "Dia");
  await page.getByLabel("Data").fill(requireE2EEnv("E2E_REPETIR_DIA"));
  // "Outro Cliente E2E Repetir" também contém o nome: fica fora pelo hasNotText
  const cartoes = page
    .getByTestId("agenda-appt")
    .filter({ hasText: "Cliente E2E Repetir" })
    .filter({ hasNotText: "Outro Cliente E2E Repetir" });
  await expect(cartoes).toHaveCount(2, { timeout: 30_000 });
  await cartoes.nth(hora === "10:00" ? 0 : 1).click();
  const detalhe = page.getByRole("dialog", { name: "Detalhes do atendimento" });
  await expect(detalhe).toBeVisible();
  await expect(detalhe).toContainText(hora);
  return detalhe;
}

/**
 * O caminho inteiro do "Repetir": toda semana, 4 vezes; confere a prévia (livre,
 * feriado, Google, ocupado), confirma ou não o Google, cria, confere o resultado
 * e fecha; o detalhe recarregado já não oferece "Repetir".
 */
async function repetirQuatroSemanas(page: Page, hora: "10:00" | "15:00", confirmarGoogle: boolean) {
  const detalhe = await abrirDetalhe(page, hora);
  await detalhe.getByRole("button", { name: "Repetir", exact: true }).click();
  const repetir = page.getByRole("dialog", { name: "Repetir atendimento" });
  await expect(repetir).toBeVisible();
  await repetir.getByLabel("Toda semana").click();
  await repetir.getByLabel("Quantas vezes (de 1 a 52)").fill("4");
  await repetir.getByRole("button", { name: "Ver datas" }).click();

  // a prévia: o banco decidiu cada data, e nada foi gravado ainda
  const datas = repetir.getByRole("list", { name: "Datas da repetição" }).getByRole("listitem");
  await expect(datas).toHaveCount(4, { timeout: 30_000 });
  await expect(datas.nth(0)).toContainText("Livre.");
  await expect(datas.nth(1)).toContainText("Não será criada: feriado, estabelecimento fechado.");
  await expect(datas.nth(2)).toContainText("Atenção: compromisso na agenda do Google.");
  await expect(datas.nth(3)).toContainText(
    "Não será criada: o profissional já tem atendimento nesse horário.",
  );
  // só o Google pede confirmação; as recusas não têm caixa
  await expect(repetir.getByRole("checkbox", { name: "Marcar mesmo assim" })).toHaveCount(1);
  if (confirmarGoogle) {
    await datas.nth(2).getByRole("checkbox", { name: "Marcar mesmo assim" }).click();
  }
  const criar = repetir.getByRole("button", {
    name: confirmarGoogle ? "Criar 2 agendamentos" : "Criar 1 agendamento",
  });
  await expect(criar).toBeEnabled();
  await criar.click();

  // o resultado: o que entrou e o que ficou de fora, e por quê
  await expect(repetir.getByRole("status")).toContainText(
    confirmarGoogle ? "2 agendamentos criados." : "1 agendamento criado.",
    { timeout: 30_000 },
  );
  await expect(
    repetir.getByRole("list", { name: "Agendamentos criados" }).getByRole("listitem"),
  ).toHaveCount(confirmarGoogle ? 2 : 1);
  const fora = repetir.getByRole("list", { name: "Datas que ficaram de fora" });
  await expect(fora).toContainText("feriado, estabelecimento fechado");
  await expect(fora).toContainText("o profissional já tem atendimento nesse horário");
  if (confirmarGoogle) {
    await expect(fora.getByRole("listitem")).toHaveCount(2);
  } else {
    await expect(fora).toContainText("compromisso no Google (não confirmado)");
    await expect(fora.getByRole("listitem")).toHaveCount(3);
  }

  // ao fechar, a agenda recarrega: o atendimento já é uma série e não se repete
  // de novo por aqui
  await repetir.getByRole("button", { name: "Fechar", exact: true }).click();
  await expect(repetir).toBeHidden();
  await expect(detalhe.getByRole("button", { name: "Repetir", exact: true })).toHaveCount(0, {
    timeout: 30_000,
  });
}

test.describe("Repetir atendimento", () => {
  test("a dona, no desktop, repete toda semana e confirma a data do Google", async ({
    browser,
  }) => {
    await comoEquipe(browser, "Dono", false, (page) => repetirQuatroSemanas(page, "10:00", true));
  });

  test("a recepção, no celular, repete toda semana sem confirmar o Google", async ({ browser }) => {
    await comoEquipe(browser, "Recepção", true, (page) =>
      repetirQuatroSemanas(page, "15:00", false),
    );
  });
});
