import { writeFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { escolherDiaNoAgendar } from "./support/agendamento";

/**
 * Confirmação do agendamento (jornada J1 do G0-E2E), no navegador real: o visitante
 * (sem conta) agenda pelo /agendar com nome e telefone e vê "Agendamento solicitado"
 * ou "confirmado". A confirmação por WhatsApp sai depois, pela rotina
 * barber-reminders: o executor a chama com o segredo do cron e confere, na Evolution
 * SIMULADA, UMA mensagem ao telefone do cliente com a loja, o horário e o link seguro
 * do horário, e que chamar a rotina de novo não manda outra. Depois, o executor roda
 * o segundo teste deste arquivo com o link da mensagem: ele abre o horário certo (a
 * loja desta execução, às 10:00 do dia-alvo).
 *
 * Fixture: tests/e2e/fixtures/confirmacao-do-agendamento.sql (loja na vitrine,
 * ligada à instância simulada "e2e-confirmacao"). Executor:
 * scripts/e2e/confirmacao-do-agendamento-banco-local.sh, que confere o banco e a
 * Evolution simulada e apaga tudo pelos IDs.
 */

// sem trace nem screenshot: o link da confirmação (/horario#t=<chave>) é a credencial
// do cliente, e o trace de falha (artefato do CI) a guardaria
test.use({ trace: "off", screenshot: "off" });

// o executor roda o primeiro teste (agendar), chama a rotina e só então o segundo
// (abrir o link da mensagem), com E2E_CONFIRMACAO_LINK
const LINK = process.env.E2E_CONFIRMACAO_LINK ?? "";

// só pelo executor (que aplica a fixture e confere o banco) e só no projeto desktop.
// Pular não vira falso verde: sem o teste, a conferência do executor reprova
test.skip(
  !process.env.E2E_CONFIRMACAO_TOKEN,
  "roda só por scripts/e2e/confirmacao-do-agendamento-banco-local.sh",
);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "um fluxo só, no desktop");
});

const TOKEN = process.env.E2E_CONFIRMACAO_TOKEN ?? "";
const LOJA = `CI E2E Confirmacao ${TOKEN}`;

test.beforeAll(() => {
  assertMutableE2ETarget("confirmação do agendamento por WhatsApp");
  requireE2EEnv("E2E_CONFIRMACAO_TOKEN");
  requireE2EEnv("E2E_CONFIRMACAO_DIA");
});

test("o visitante agenda pelo /agendar e o pedido sai para a confirmação", async ({ page }) => {
  test.skip(LINK !== "", "a etapa do link roda depois da rotina");
  test.setTimeout(180_000);
  const dia = requireE2EEnv("E2E_CONFIRMACAO_DIA");
  const telefone = requireE2EEnv("E2E_CONFIRMACAO_TELEFONE");

  await page.goto("/agendar/e2e-confirmacao-do-agendamento");
  // o /agendar é DESTA execução (o nome da loja leva o token)
  await expect(page.getByText(LOJA).first()).toBeVisible({ timeout: 60_000 });
  await page
    .getByText(/Corte E2E Confirmacao/)
    .first()
    .click();
  await expect(page.getByText(/Profissional E2E Confirmacao/).first()).toBeVisible({
    timeout: 30_000,
  });
  await page
    .getByText(/Profissional E2E Confirmacao/)
    .first()
    .click();
  await escolherDiaNoAgendar(page, dia);
  await page.getByRole("button", { name: "10:00", exact: true }).click({ timeout: 30_000 });

  await expect(page.getByRole("heading", { name: /resumo do agendamento/i })).toBeVisible();
  await page.getByRole("button", { name: /continuar para confirmação/i }).click();
  await page.getByLabel(/^nome$/i).fill("Cliente E2E Confirmacao");
  await page.getByLabel(/^telefone$/i).fill(telefone);

  const reserva = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/public/booking" && r.request().method() === "POST",
    { timeout: 60_000 },
  );
  await page.getByRole("button", { name: /finalizar agendamento/i }).click();
  const resposta = await reserva;
  expect(resposta.status()).toBe(201);
  const corpo = (await resposta.json()) as { ok?: boolean; appointment_id?: string };
  expect(corpo.ok).toBe(true);
  await expect(
    page.getByRole("heading", { name: /agendamento (solicitado|confirmado)/i }),
  ).toBeVisible({ timeout: 30_000 });
  // o executor confere no banco e na Evolution simulada que ESTE agendamento saiu
  writeFileSync(
    requireE2EEnv("E2E_RESULTADO"),
    JSON.stringify({ appointment_id: corpo.appointment_id }),
  );
});

test("o link da confirmação abre o horário agendado", async ({ page }) => {
  test.skip(LINK === "", "roda depois da rotina, com o link da mensagem");
  test.setTimeout(120_000);
  const dia = requireE2EEnv("E2E_CONFIRMACAO_DIA");
  // o link aponta para o app de teste (o executor confere a origem); abre só o caminho
  const destino = new URL(LINK);
  expect(destino.pathname).toBe("/horario");
  // a falha de navegação sai sem a URL (o fragmento #t= é a credencial do cliente)
  try {
    await page.goto(`${destino.pathname}${destino.hash}`);
  } catch {
    throw new Error("não abriu o link da confirmação (URL omitida: é credencial)");
  }
  await expect(page.getByText(LOJA).first()).toBeVisible({ timeout: 60_000 });
  const titulo = page.getByRole("heading", { level: 1 });
  await expect(titulo).toContainText("10:00");
  const data = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    weekday: "long",
    day: "2-digit",
    month: "long",
  }).format(new Date(`${dia}T12:00:00-03:00`));
  await expect(titulo).toContainText(data);
  await expect(page.getByRole("button", { name: "Remarcar", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancelar horário", exact: true })).toBeVisible();
});
