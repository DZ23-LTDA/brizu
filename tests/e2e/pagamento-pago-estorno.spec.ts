import { writeFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { navegadorLogado } from "./support/equipe-de-teste";

/**
 * Pago e estorno da cobrança online (jornada J6-B do G0-E2E, A2), no navegador real:
 * a dona abre o detalhe do agendamento de amanhã às 10:00 e vê a cobrança online.
 * Entre os testes, o executor manda ao /webhook/stripe do app (o app de e2e com a
 * válvula STRIPE_API_SIMULADA_URL) eventos assinados localmente, e o webhook
 * consulta a Stripe SIMULADA local (scripts/e2e/stripe-simulada.mjs), nunca a de
 * verdade: checkout.session.completed leva a cobrança a PAID (a dona vê "Pago
 * online") e charge.refunded, com a reserva do estorno que o botão do painel
 * criaria, leva a REFUNDED (a dona vê "Estornado").
 *
 * O executor chama cada teste por --grep, na ordem; cada um grava o token da
 * execução numa marca própria só no fim, e o executor exige cada uma (spec pulado
 * ou cortado não vira verde).
 *
 * Fixture: tests/e2e/fixtures/pagamento-pago-estorno.sql. Executor:
 * scripts/e2e/pagamento-pago-estorno-banco-local.sh.
 */

// sem trace nem captura de tela: o login digita a senha e as chamadas seguintes levam
// o token de sessão; um trace guardaria os dois
test.use({ trace: "off", screenshot: "off" });

// só pelo executor (que aplica a fixture, assina os eventos e confere o banco) e só
// no projeto desktop
test.skip(
  !process.env.E2E_PAGO_TOKEN,
  "roda só por scripts/e2e/pagamento-pago-estorno-banco-local.sh",
);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "um fluxo só, no desktop");
});

const TOKEN = process.env.E2E_PAGO_TOKEN ?? "";
const LOJA = `CI E2E Pago ${TOKEN}`;
const CLIENTE = "Cliente E2E Pago";

test.beforeAll(() => {
  assertMutableE2ETarget("pago e estorno (Stripe simulada local)");
  requireE2EEnv("E2E_PAGO_TOKEN");
  requireE2EEnv("E2E_PAGO_AMANHA");
  requireE2EEnv("E2E_PAGO_SENHA");
  requireE2EEnv("E2E_PAGO_MARCA");
});

/** A dona abre a Agenda no dia de amanhã e o detalhe do atendimento das 10:00. */
async function seloDoPagamento(page: Page) {
  await page.goto("/admin/agenda");
  await expect(page).toHaveURL((url) => url.pathname === "/admin/agenda");
  const aba = page.getByRole("tab", { name: "Dia", exact: true });
  if (await aba.isVisible()) await aba.click();
  await page.getByLabel("Data").fill(requireE2EEnv("E2E_PAGO_AMANHA"));
  const cartao = page.getByTestId("agenda-appt").filter({ hasText: CLIENTE });
  await expect(cartao).toHaveCount(1, { timeout: 30_000 });
  await cartao.click();
  const detalhe = page.getByRole("dialog", { name: "Detalhes do atendimento" });
  await expect(detalhe).toBeVisible();
  await expect(detalhe).toContainText("10:00");
  await expect(detalhe).toContainText(CLIENTE);
  // o valor e o meio da cobrança online (R$ 50,00 · cartão)
  await expect(detalhe.getByText(/R\$\s*50,00 · cartão/)).toBeVisible({ timeout: 30_000 });
  return detalhe;
}

async function comoDona(
  browser: Parameters<typeof navegadorLogado>[0],
  fluxo: (page: Page) => Promise<void>,
) {
  const { contexto, page } = await navegadorLogado(browser, {
    email: "e2e-pagpago-dona@teste.invalid",
    senha: requireE2EEnv("E2E_PAGO_SENHA"),
    contexto: new RegExp(`${LOJA} \\(Dono\\)`),
  });
  try {
    await fluxo(page);
  } finally {
    await contexto.close();
  }
}

/** O selo do detalhe tem só o texto esperado (nenhum dos outros estados). */
async function soEste(detalhe: Awaited<ReturnType<typeof seloDoPagamento>>, texto: string) {
  await expect(detalhe.getByText(texto, { exact: true })).toBeVisible({ timeout: 30_000 });
  for (const outro of ["Aguardando pagamento online", "Pago online", "Estornado"]) {
    if (outro !== texto) await expect(detalhe.getByText(outro, { exact: true })).toHaveCount(0);
  }
}

test("antes do webhook: a dona vê a cobrança online aguardando", async ({ browser }) => {
  test.setTimeout(120_000);
  await comoDona(browser, async (page) => {
    await soEste(await seloDoPagamento(page), "Aguardando pagamento online");
  });
  writeFileSync(requireE2EEnv("E2E_PAGO_MARCA"), `antes:${TOKEN}`);
});

test("depois do pagamento: a dona vê pago online", async ({ browser }) => {
  test.setTimeout(120_000);
  await comoDona(browser, async (page) => {
    await soEste(await seloDoPagamento(page), "Pago online");
  });
  writeFileSync(requireE2EEnv("E2E_PAGO_MARCA"), `pago:${TOKEN}`);
});

test("depois do estorno: a dona vê estornado", async ({ browser }) => {
  test.setTimeout(120_000);
  await comoDona(browser, async (page) => {
    await soEste(await seloDoPagamento(page), "Estornado");
  });
  writeFileSync(requireE2EEnv("E2E_PAGO_MARCA"), `estornado:${TOKEN}`);
});
