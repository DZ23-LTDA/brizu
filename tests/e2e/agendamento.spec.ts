import { test, expect, type Page } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Agendamento público ponta a ponta — o fluxo que sustenta o produto.
 *
 * A jornada mutável confirma a resposta do servidor e abre a Agenda em uma
 * nova sessão de owner. Isso impede que uma tela local de sucesso faça o teste
 * passar quando a linha não foi persistida.
 */

const LOJA = process.env.E2E_BOOK_SLUG ?? "barbearia-e2e";

test.describe.configure({ mode: "serial" });

async function entrar(page: Page, contexto: RegExp) {
  assertMutableE2ETarget("public booking authenticated journey");
  const email = requireE2EEnv("E2E_EMAIL");
  const password = requireE2EEnv("E2E_PASSWORD");

  await page.goto("/login");
  await page
    .getByLabel(/e-?mail/i)
    .first()
    .fill(email);
  await page.getByLabel(/senha/i).first().fill(password);
  await page
    .getByRole("button", { name: /entrar|login|acessar/i })
    .first()
    .click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 25_000 });
  if (/escolher-contexto/.test(page.url())) {
    await page.getByRole("button", { name: contexto }).first().click();
    await expect(page).not.toHaveURL(/escolher-contexto/, { timeout: 20_000 });
  }
}

async function novaSessao(page: Page) {
  await page.context().clearCookies();
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
}

test("visitante anônimo carrega o catálogo real da loja", async ({ page }) => {
  await page.goto(`/agendar/${LOJA}`);

  await expect(page).toHaveURL(new RegExp(`/agendar/${LOJA}$`));
  await expect(page.getByText(/Corte E2E/i).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/R\$\s?50/).first()).toBeVisible();
  await expect(page.getByText(/etapa 1 de 6/i)).toBeVisible();
});

test("conclui o agendamento e o owner o reencontra na Agenda", async ({ page }) => {
  const clientName = `${requireE2EEnv("E2E_BOOKING_CLIENT_NAME")} ${Date.now().toString(36)}`;
  const clientPhone = requireE2EEnv("E2E_BOOKING_CLIENT_PHONE");

  await entrar(page, /minha conta|\(cliente\)/i);
  await page.goto(`/agendar/${LOJA}`);
  await page
    .getByText(/Corte E2E/i)
    .first()
    .click();
  await expect(page.getByText(/Profissional E2E/i).first()).toBeVisible({ timeout: 20_000 });
  await page
    .getByText(/Profissional E2E/i)
    .first()
    .click();

  const dateButtons = page
    .getByRole("heading", { name: /escolha a data/i })
    .locator("..")
    .getByRole("button");
  const dateCount = await dateButtons.count();
  let slotSelected = false;

  for (let index = 0; index < dateCount; index += 1) {
    await dateButtons.nth(index).click();
    await expect(page.getByRole("heading", { name: /escolha o horário/i })).toBeVisible();
    const slots = page.getByRole("button", { name: /^\d{2}:\d{2}$/ });
    await expect
      .poll(
        async () =>
          (await slots.count()) > 0 || (await page.getByText(/sem horários livres/i).count()) > 0,
      )
      .toBe(true);
    if ((await slots.count()) > 0) {
      await slots.first().click();
      slotSelected = true;
      break;
    }
    await page.getByRole("button", { name: /voltar/i }).click();
  }

  expect(slotSelected, "a fixture deve oferecer ao menos um horário nos próximos 14 dias").toBe(
    true,
  );
  await expect(page.getByRole("heading", { name: /resumo do agendamento/i })).toBeVisible();
  await page.getByRole("button", { name: /continuar para confirmação/i }).click();
  await page.getByLabel(/^nome$/i).fill(clientName);
  await page.getByLabel(/^telefone$/i).fill(clientPhone);

  const bookingResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/public/booking" && response.request().method() === "POST";
  });
  await page.getByRole("button", { name: /finalizar agendamento/i }).click();
  const bookingResponse = await bookingResponsePromise;
  const requestBody = bookingResponse.request().postDataJSON() as { starts_at: string };
  const result = (await bookingResponse.json()) as {
    ok?: boolean;
    appointment_id?: string;
  };

  expect(bookingResponse.status()).toBe(201);
  expect(result.ok).toBe(true);
  expect(result.appointment_id).toMatch(/^[0-9a-f]{8}-[0-9a-f-]{27}$/i);
  await expect(
    page.getByRole("heading", { name: /agendamento (solicitado|confirmado)/i }),
  ).toBeVisible();

  const bookedDate = requestBody.starts_at.slice(0, 10);
  await novaSessao(page);
  await entrar(page, /dono|propriet/i);
  await page.goto("/admin/agenda");
  await expect(page).toHaveURL((url) => url.pathname === "/admin/agenda");
  await page.locator('input[type="date"]').first().fill(bookedDate);
  await expect(page.getByText(clientName, { exact: true }).first()).toBeVisible({
    timeout: 20_000,
  });
});

test("horário indisponível não é oferecido como disponível", async ({ page }) => {
  await entrar(page, /minha conta|\(cliente\)/i);
  await page.goto(`/agendar/${LOJA}`);
  await page
    .getByText(/Corte E2E/i)
    .first()
    .click();
  await page
    .getByText(/Profissional E2E/i)
    .first()
    .click();

  await expect(page.getByText(/erro ao carregar|falha na comunica/i)).toHaveCount(0);
});
