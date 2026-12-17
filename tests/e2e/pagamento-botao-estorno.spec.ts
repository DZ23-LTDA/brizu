import { writeFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { navegadorLogado } from "./support/equipe-de-teste";
import { sessaoPelaApi } from "./support/sessao-pela-api";

/**
 * Estorno pelo botão do painel (jornada J6-C do G0-E2E, A2 fatia 4), no navegador
 * real, com o app de e2e na válvula STRIPE_API_SIMULADA_URL (o estorno vai à Stripe
 * SIMULADA local, nunca à de verdade):
 *   1. a recepção (membro que NÃO é dono) pede o estorno pela API com a sessão
 *      dela: a rota recusa (403), antes de qualquer chamada à Stripe;
 *   2. a dona abre o detalhe do agendamento (cobrança "Pago online"), clica
 *      "Estornar", confirma e vê "Estornado"; o mesmo pedido, reenviado com a
 *      mesma chave de idempotência, devolve a resposta que a ROTA gravou (sem um
 *      segundo estorno). A idempotência da chamada à Stripe (o retry depois de a
 *      Stripe criar o refund e a resposta se perder) é o e2e da fatia 4c.
 * O executor confere o banco e o registro da simulada depois de cada teste. Cada
 * teste grava o token numa marca própria só no fim (spec pulado não vira verde).
 *
 * Fixture: tests/e2e/fixtures/pagamento-botao-estorno.sql. Executor:
 * scripts/e2e/pagamento-botao-estorno-banco-local.sh.
 */

// sem trace nem captura de tela: o login digita a senha e as chamadas seguintes levam
// o token de sessão; um trace guardaria os dois
test.use({ trace: "off", screenshot: "off" });

// só pelo executor (que aplica a fixture, assina os eventos e confere o banco) e só
// no projeto desktop
test.skip(
  !process.env.E2E_ESTORNO_TOKEN,
  "roda só por scripts/e2e/pagamento-botao-estorno-banco-local.sh",
);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "um fluxo só, no desktop");
});

const TOKEN = process.env.E2E_ESTORNO_TOKEN ?? "";
const LOJA = `CI E2E Estorno ${TOKEN}`;
const CLIENTE = "Cliente E2E Estorno";

test.beforeAll(() => {
  assertMutableE2ETarget("estorno pelo botão (Stripe simulada local)");
  requireE2EEnv("E2E_ESTORNO_TOKEN");
  requireE2EEnv("E2E_ESTORNO_AMANHA");
  requireE2EEnv("E2E_ESTORNO_SENHA");
  requireE2EEnv("E2E_ESTORNO_MARCA");
});

/** A dona abre a Agenda no dia de amanhã e o detalhe do atendimento das 10:00. */
async function seloDoPagamento(page: Page) {
  await page.goto("/admin/agenda");
  await expect(page).toHaveURL((url) => url.pathname === "/admin/agenda");
  const aba = page.getByRole("tab", { name: "Dia", exact: true });
  if (await aba.isVisible()) await aba.click();
  await page.getByLabel("Data").fill(requireE2EEnv("E2E_ESTORNO_AMANHA"));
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
    email: "e2e-pagestorno-dona@teste.invalid",
    senha: requireE2EEnv("E2E_ESTORNO_SENHA"),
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

const PAGAMENTO = "e3900000-0000-4000-8000-0000000000c1";

test("a recepção (não é dona) pede o estorno pela API e é recusada", async ({ playwright }) => {
  test.setTimeout(60_000);
  const sessao = await sessaoPelaApi(
    "e2e-pagestorno-recepcao@teste.invalid",
    requireE2EEnv("E2E_ESTORNO_SENHA"),
  );
  const api = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const resposta = await api.post(`/api/payments/${PAGAMENTO}/refund`, {
      headers: {
        authorization: `Bearer ${sessao.access_token}`,
        "idempotency-key": `estorno-recepcao-${TOKEN}`,
      },
      data: {},
    });
    // 403 da guarda do DONO (assertShopOwner: FORBIDDEN), não outra recusa (sessão
    // inválida daria 401 UNAUTHORIZED; chave ausente, 400)
    expect(resposta.status(), "estorno de quem não é dono").toBe(403);
    expect(await resposta.json()).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  } finally {
    await api.dispose();
  }
  writeFileSync(requireE2EEnv("E2E_ESTORNO_MARCA"), `recusado:${TOKEN}`);
});

test("a dona estorna pelo botão, vê estornado, e o mesmo pedido de novo não estorna de novo", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await comoDona(browser, async (page) => {
    const detalhe = await seloDoPagamento(page);
    await soEste(detalhe, "Pago online");
    await detalhe.getByRole("button", { name: "Estornar", exact: true }).click();
    const confirmacao = page.getByRole("alertdialog", { name: /Estornar R\$\s*50,00\?/ });
    await expect(confirmacao).toBeVisible();
    const [pedido] = await Promise.all([
      page.waitForRequest(
        (r) => r.method() === "POST" && r.url().endsWith(`/api/payments/${PAGAMENTO}/refund`),
      ),
      confirmacao.getByRole("button", { name: "Estornar", exact: true }).click(),
    ]);
    const resposta = await pedido.response();
    expect(resposta?.status(), "estorno da dona").toBe(200);
    await expect(
      page.getByText(/Estorno feito\. O valor volta para o cliente/).first(),
    ).toBeVisible({ timeout: 30_000 });
    await soEste(detalhe, "Estornado");
    await expect(detalhe.getByRole("button", { name: "Estornar", exact: true })).toHaveCount(0);
    // o MESMO pedido (mesma sessão, mesma chave de idempotência e corpo), de novo:
    // a resposta que a rota gravou, sem um segundo estorno (o executor confere na
    // simulada); o retry depois de uma falha no meio é o e2e da fatia 4c
    const deNovo = await page.request.fetch(pedido);
    expect(deNovo.status(), "o mesmo pedido de novo").toBe(200);
    expect(await deNovo.json()).toMatchObject({ ok: true, data: { status: "REFUNDED" } });
  });
  writeFileSync(requireE2EEnv("E2E_ESTORNO_MARCA"), `estornado:${TOKEN}`);
});
