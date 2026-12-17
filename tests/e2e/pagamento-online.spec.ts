import { writeFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { navegadorLogado } from "./support/equipe-de-teste";

/**
 * Pagamento online (jornada J6 do G0-E2E, opção A1: a parte local, sem rede e sem
 * chave da Stripe), no navegador real: a dona abre o detalhe do agendamento de
 * amanhã às 10:00 e vê a cobrança online "Aguardando pagamento online" (R$ 50,00,
 * cartão). Entre os dois testes, o executor manda ao /webhook/stripe do app um
 * evento com assinatura forjada (recusado, nada muda), um checkout.session.expired
 * assinado com sessão que não confere (só o alerta de conciliação) e o
 * checkout.session.expired assinado certo (a cobrança vai a EXPIRED). Depois, a
 * dona vê "Pagamento não concluído" no mesmo detalhe.
 *
 * O executor chama cada teste por --grep, na ordem; cada um grava o token da
 * execução numa marca própria só no fim, e o executor exige as duas (spec pulado
 * ou cortado não vira verde). O pago e o estorno ficam fora (pedem a API da
 * Stripe): pendência registrada no commit.
 *
 * Fixture: tests/e2e/fixtures/pagamento-online.sql. Executor:
 * scripts/e2e/pagamento-online-banco-local.sh.
 */

// sem trace nem captura de tela: o login digita a senha e as chamadas seguintes levam
// o token de sessão; um trace guardaria os dois
test.use({ trace: "off", screenshot: "off" });

// só pelo executor (que aplica a fixture, assina os eventos e confere o banco) e só
// no projeto desktop
test.skip(
  !process.env.E2E_PAGAMENTO_TOKEN,
  "roda só por scripts/e2e/pagamento-online-banco-local.sh",
);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "um fluxo só, no desktop");
});

const TOKEN = process.env.E2E_PAGAMENTO_TOKEN ?? "";
const LOJA = `CI E2E Pagamento ${TOKEN}`;
const CLIENTE = "Cliente E2E Pagamento";

test.beforeAll(() => {
  assertMutableE2ETarget("pagamento online (webhook assinado localmente)");
  requireE2EEnv("E2E_PAGAMENTO_TOKEN");
  requireE2EEnv("E2E_PAGAMENTO_AMANHA");
  requireE2EEnv("E2E_PAGAMENTO_SENHA");
  requireE2EEnv("E2E_PAGAMENTO_MARCA");
});

/** A dona abre a Agenda no dia de amanhã e o detalhe do atendimento das 10:00. */
async function seloDoPagamento(page: Page) {
  await page.goto("/admin/agenda");
  await expect(page).toHaveURL((url) => url.pathname === "/admin/agenda");
  const aba = page.getByRole("tab", { name: "Dia", exact: true });
  if (await aba.isVisible()) await aba.click();
  await page.getByLabel("Data").fill(requireE2EEnv("E2E_PAGAMENTO_AMANHA"));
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
    email: "e2e-pagamento-dona@teste.invalid",
    senha: requireE2EEnv("E2E_PAGAMENTO_SENHA"),
    contexto: new RegExp(`${LOJA} \\(Dono\\)`),
  });
  try {
    await fluxo(page);
  } finally {
    await contexto.close();
  }
}

test("antes do webhook: a dona vê a cobrança online aguardando", async ({ browser }) => {
  test.setTimeout(120_000);
  await comoDona(browser, async (page) => {
    const detalhe = await seloDoPagamento(page);
    await expect(detalhe.getByText("Aguardando pagamento online", { exact: true })).toBeVisible();
    await expect(detalhe.getByText("Pagamento não concluído", { exact: true })).toHaveCount(0);
  });
  writeFileSync(requireE2EEnv("E2E_PAGAMENTO_MARCA"), `antes:${TOKEN}`);
});

test("depois do webhook: a dona vê o pagamento não concluído", async ({ browser }) => {
  test.setTimeout(120_000);
  await comoDona(browser, async (page) => {
    const detalhe = await seloDoPagamento(page);
    await expect(detalhe.getByText("Pagamento não concluído", { exact: true })).toBeVisible();
    await expect(detalhe.getByText("Aguardando pagamento online", { exact: true })).toHaveCount(0);
  });
  writeFileSync(requireE2EEnv("E2E_PAGAMENTO_MARCA"), `depois:${TOKEN}`);
});
