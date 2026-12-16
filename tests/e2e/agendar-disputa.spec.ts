import { appendFileSync, mkdirSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { diaAlvo, diasAte, LOJA, PROFISSIONAL, SERVICO } from "./support/agendamento";
import { assertMutableE2ETarget } from "./support/safety";

/**
 * TEC-23, aceite 3: dois visitantes disputam a mesma vaga de verdade, no banco
 * descartável. B reserva enquanto A preenche os dados; A recebe o conflito, vê o
 * aviso, escolhe outro horário do mesmo dia e confirma sem redigitar.
 *
 * Roda por scripts/e2e/agendamento-banco-local.sh (celular e computador), que
 * confere no banco as duas reservas.
 */
test.skip(!process.env.E2E_BOOK_TOKEN, "sem a fixture do agendamento");

const horarios = (page: Page) => page.getByRole("button", { name: /^\d{2}:\d{2}$/ });

async function ateOsHorarios(page: Page) {
  await page.goto(`/agendar/${LOJA}`);
  // antes de qualquer reserva: o app lê o banco desta execução (token no nome da loja)
  await expect(page).toHaveTitle(new RegExp(process.env.E2E_BOOK_TOKEN!), { timeout: 30_000 });
  await page.getByText(SERVICO).first().click();
  await page.getByText(PROFISSIONAL).first().click();
  await page
    .getByRole("heading", { name: /escolha a data/i })
    .locator("..")
    .getByRole("button")
    .nth(diasAte(diaAlvo()))
    .click();
  await expect(horarios(page).first()).toBeVisible({ timeout: 30_000 });
}

async function irAosDados(page: Page, hora: string) {
  await page.getByRole("button", { name: hora, exact: true }).click();
  await page.getByRole("button", { name: /continuar para confirmação/i }).click();
}

async function preencher(page: Page, nome: string, telefone: string) {
  await page.getByLabel(/^nome$/i).fill(nome);
  await page.getByLabel(/^telefone$/i).fill(telefone);
}

async function finalizar(page: Page) {
  const resposta = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/public/booking" && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: /finalizar agendamento/i }).click();
  return resposta;
}

test("dois visitantes disputam a mesma vaga", async ({ page, browser }) => {
  test.setTimeout(240_000);
  assertMutableE2ETarget("public booking dispute");
  const celular = test.info().project.name === "mobile-chromium";
  const viewport = celular ? { width: 390, height: 844 } : { width: 1280, height: 800 };
  await page.setViewportSize(viewport);
  const sufixo = `${celular ? "cel" : "pc"} ${Date.now().toString(36)}`;
  const nomeA = `Disputa A ${sufixo}`;
  const nomeB = `Disputa B ${sufixo}`;
  // um telefone por pessoa e por tela: o mesmo reaproveitaria a ficha, com o nome antigo
  const telefone = celular ? ["61988880001", "61988880002"] : ["61988880003", "61988880004"];

  await ateOsHorarios(page);
  // o horário que o teste de reserva usa depois fica de fora
  const reservado = process.env.E2E_HORA_LIVRE ?? "10:30";
  const livres = (await horarios(page).allTextContents())
    .map((t) => t.trim())
    .filter((t) => t !== reservado);
  expect(livres.length, "o dia precisa de dois horários livres").toBeGreaterThan(1);
  const [disputada, alternativa] = livres;
  await irAosDados(page, disputada);
  await preencher(page, nomeA, telefone[0]);

  const outro = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    timezoneId: "America/Sao_Paulo",
    locale: "pt-BR",
    viewport,
  });
  const reservas: Array<{ nome: string; starts_at: string; id: string }> = [];
  const anotar = async (nome: string, resposta: Awaited<ReturnType<typeof finalizar>>) => {
    expect(resposta.status()).toBe(201);
    const corpo = (await resposta.json()) as { appointment_id: string };
    const pedido = resposta.request().postDataJSON() as { starts_at: string };
    reservas.push({ nome, starts_at: pedido.starts_at, id: corpo.appointment_id });
  };
  try {
    const b = await outro.newPage();
    await ateOsHorarios(b);
    await irAosDados(b, disputada);
    await preencher(b, nomeB, telefone[1]);
    await anotar(nomeB, await finalizar(b));
  } finally {
    await outro.close();
  }

  expect((await finalizar(page)).status()).toBe(409);
  const aviso = page.getByTestId("aviso-horario-ocupado");
  await expect(aviso).toBeFocused();
  // recorte do aviso de horário ocupado (409), anexado ao CI como prova visual; a captura
  // é evidência, não critério: se falhar, vira anotação e não reprova o teste
  try {
    mkdirSync("test-results/visual", { recursive: true });
    await aviso.screenshot({
      path: `test-results/visual/409-${test.info().project.name}.png`,
    });
  } catch (erro) {
    test.info().annotations.push({
      type: "captura-visual",
      description: `409: ${(erro as Error).message.split("\n")[0]}`,
    });
  }
  await expect(horarios(page).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: disputada, exact: true })).toHaveCount(0);

  await irAosDados(page, alternativa);
  await expect(page.getByLabel(/^nome$/i)).toHaveValue(nomeA);
  await anotar(nomeA, await finalizar(page));
  await expect(
    page.getByRole("heading", { name: /agendamento (solicitado|confirmado)/i }),
  ).toBeVisible();

  if (process.env.E2E_RESULTADO_DISPUTA) {
    for (const r of reservas) {
      appendFileSync(process.env.E2E_RESULTADO_DISPUTA, `${r.id}|${r.nome}|${r.starts_at}\n`);
    }
  }
});
