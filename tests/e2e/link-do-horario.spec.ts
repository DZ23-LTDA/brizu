import { test, expect, type Page } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Link do horário de ponta a ponta (jornada J2 do G0-E2E), no navegador real e
 * sem nada simulado: o cliente sem conta abre o link, remarca para outro dia às
 * 15:00 (o servidor grava), recarrega e continua vendo o horário novo, cancela, e
 * o link velho já não age (mostra "Este link não vale mais").
 *
 * Fixture: tests/e2e/fixtures/link-do-horario.sql (loja aberta das 08:00 às 20:00,
 * agendamento confirmado às 10:00 no 1º dia-alvo e o link dele, com só o hash do
 * token no banco). Executor: scripts/e2e/link-do-horario-banco-local.sh, que confere
 * no banco o agendamento cancelado no dia novo às 15:00, com a remarcação contada no
 * link, e apaga tudo pelos IDs.
 */

// sem trace nem screenshot: a URL do link (/horario#t=<chave>) é a credencial do
// cliente, e o trace de falha (artefato do CI) a guardaria
test.use({ trace: "off", screenshot: "off" });

// só pelo executor (que aplica a fixture e confere o banco) e só no projeto desktop.
// Pular não vira falso verde: sem o teste, a conferência do executor reprova
test.skip(
  !process.env.E2E_LINK_HORARIO_TOKEN,
  "roda só por scripts/e2e/link-do-horario-banco-local.sh",
);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "um fluxo só, no desktop");
});

const TOKEN = process.env.E2E_LINK_HORARIO_TOKEN ?? "";
const LOJA = `CI E2E Link ${TOKEN}`;

test.beforeAll(() => {
  assertMutableE2ETarget("link do horário: remarcar e cancelar");
  requireE2EEnv("E2E_LINK_HORARIO_TOKEN");
  requireE2EEnv("E2E_LINK_HORARIO_CHAVE");
  requireE2EEnv("E2E_LINK_HORARIO_DIA_NOVO");
});

/** Abre o link do zero (só o que vem depois do "#" não recarregaria a página). */
async function abrirLink(page: Page, chave: string) {
  await page.goto("about:blank");
  await page.goto(`/horario#t=${chave}`);
}

test("o cliente remarca pelo link, o horário novo fica, cancela, e o link velho não age", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const chave = requireE2EEnv("E2E_LINK_HORARIO_CHAVE");
  const diaNovo = requireE2EEnv("E2E_LINK_HORARIO_DIA_NOVO");
  // a data como o título a escreve ("sábado, 20 de dezembro"), no fuso da loja
  const diaDoMes = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    weekday: "long",
    day: "2-digit",
    month: "long",
  }).format(new Date(`${diaNovo}T12:00:00-03:00`));

  await abrirLink(page, chave);
  // o link é DESTA execução (o nome da loja leva o token) e mostra as 10:00
  await expect(page.getByText(LOJA)).toBeVisible({ timeout: 60_000 });
  const titulo = page.getByRole("heading", { level: 1 });
  await expect(titulo).toContainText("10:00");

  // remarca: nova data, 15:00, confirma no diálogo
  await page.getByRole("button", { name: "Remarcar", exact: true }).click();
  await page.getByLabel("Nova data").fill(diaNovo);
  await page.getByRole("button", { name: "15:00", exact: true }).click({ timeout: 30_000 });
  const confirma = page.getByRole("alertdialog", { name: "Remarcar para este horário?" });
  await confirma.getByRole("button", { name: "Remarcar", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Horário remarcado" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(titulo).toContainText("15:00");
  await expect(titulo).toContainText(diaDoMes);

  // recarrega de verdade: o horário novo veio do servidor, não do estado da tela
  await abrirLink(page, chave);
  await expect(titulo).toContainText("15:00", { timeout: 60_000 });
  await expect(titulo).toContainText(diaDoMes);

  // cancela
  await page.getByRole("button", { name: "Cancelar horário", exact: true }).click();
  const cancela = page.getByRole("alertdialog", { name: "Cancelar este horário?" });
  await cancela.getByRole("button", { name: "Cancelar horário", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Horário cancelado" })).toBeVisible({
    timeout: 30_000,
  });

  // o link velho não age mais: sem remarcar nem cancelar
  await abrirLink(page, chave);
  await expect(page.getByRole("heading", { name: "Este link não vale mais" })).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByRole("button", { name: "Remarcar" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cancelar horário" })).toHaveCount(0);
});

test("com sinal pago: o link mostra o valor e o contato, sem cancelar nem remarcar", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await abrirLink(page, `e2e-sinal-pago-link-${TOKEN}`);
  await expect(page.getByText(LOJA)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/Você pagou R\$\s20,00 online/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Falar com o estabelecimento" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancelar horário" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Remarcar" })).toHaveCount(0);
});

test("com pagamento contestado: o link avisa, sem valor, sem cancelar nem remarcar", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await abrirLink(page, `e2e-contestado-link-${TOKEN}`);
  await expect(page.getByText(LOJA)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/foi contestado no cartão/)).toBeVisible();
  await expect(page.getByText(/Você pagou/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cancelar horário" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Remarcar" })).toHaveCount(0);
});
