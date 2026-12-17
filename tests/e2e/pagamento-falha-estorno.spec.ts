import { writeFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { navegadorLogado } from "./support/equipe-de-teste";
import { chavePublica, sessaoPelaApi, urlDoSupabase } from "./support/sessao-pela-api";

/**
 * Falhas do estorno pelo botão do painel (jornada J6-D do G0-E2E, A2 fatia 4c), no
 * navegador real, com o app de e2e na válvula STRIPE_API_SIMULADA_URL e a Stripe
 * SIMULADA local forçando a resposta do estorno (forcar_post_refunds, que o executor
 * grava no estado dela antes de cada teste):
 *   1. "recusar": a dona clica "Estornar" e confirma; a Stripe recusa; a dona vê o
 *      aviso de erro, a cobrança segue "Pago online" e o botão volta;
 *   2. "criar_e_falhar": a Stripe CRIA o estorno, mas a resposta se perde; a dona vê
 *      o aviso de erro, e até o próximo clique a cobrança segue paga (a tela e o
 *      banco, lido pela API com a sessão dela); no MESMO painel (a mesma chave de
 *      idempotência), o segundo clique conclui o MESMO estorno, e ela vê
 *      "Estornado".
 * O executor confere o banco e o registro da simulada depois de cada teste. Cada
 * teste grava o token numa marca própria só no fim (spec pulado não vira verde).
 *
 * Fixture: tests/e2e/fixtures/pagamento-falha-estorno.sql. Executor:
 * scripts/e2e/pagamento-falha-estorno-banco-local.sh.
 */

// sem trace nem captura de tela: o login digita a senha e as chamadas seguintes levam
// o token de sessão; um trace guardaria os dois
test.use({ trace: "off", screenshot: "off" });

// só pelo executor (que aplica a fixture, assina os eventos e confere o banco) e só
// no projeto desktop
test.skip(
  !process.env.E2E_FALHA_TOKEN,
  "roda só por scripts/e2e/pagamento-falha-estorno-banco-local.sh",
);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "um fluxo só, no desktop");
});

const TOKEN = process.env.E2E_FALHA_TOKEN ?? "";
const LOJA = `CI E2E Falha ${TOKEN}`;
const CLIENTE = "Cliente E2E Falha";

test.beforeAll(() => {
  assertMutableE2ETarget("falhas do estorno (Stripe simulada local)");
  requireE2EEnv("E2E_FALHA_TOKEN");
  requireE2EEnv("E2E_FALHA_AMANHA");
  requireE2EEnv("E2E_FALHA_SENHA");
  requireE2EEnv("E2E_FALHA_MARCA");
});

/** A dona abre a Agenda no dia de amanhã e o detalhe do atendimento das 10:00. */
async function seloDoPagamento(page: Page) {
  await page.goto("/admin/agenda");
  await expect(page).toHaveURL((url) => url.pathname === "/admin/agenda");
  const aba = page.getByRole("tab", { name: "Dia", exact: true });
  if (await aba.isVisible()) await aba.click();
  await page.getByLabel("Data").fill(requireE2EEnv("E2E_FALHA_AMANHA"));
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
    email: "e2e-pagfalha-dona@teste.invalid",
    senha: requireE2EEnv("E2E_FALHA_SENHA"),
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

const PAGAMENTO = "e3600000-0000-4000-8000-0000000000c1";

const AVISO_DE_ERRO = "Não foi possível estornar agora. Tente de novo.";

/** Abre a confirmação e confirma; devolve o status HTTP da resposta da rota. */
async function confirmarEstorno(page: Page, detalhe: Awaited<ReturnType<typeof seloDoPagamento>>) {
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
  return { status: resposta?.status(), chave: pedido.headers()["idempotency-key"] ?? "" };
}

/** O status da cobrança no banco, lido pela API com a sessão da dona (RLS do dono). */
async function statusNoBanco(): Promise<string> {
  const sessao = await sessaoPelaApi(
    "e2e-pagfalha-dona@teste.invalid",
    requireE2EEnv("E2E_FALHA_SENHA"),
  );
  const r = await fetch(
    `${urlDoSupabase()}/rest/v1/customer_payments?id=eq.${PAGAMENTO}&select=status`,
    { headers: { apikey: chavePublica(), authorization: `Bearer ${sessao.access_token}` } },
  );
  expect(r.status, "leitura da cobrança pela API").toBe(200);
  const linhas = (await r.json()) as { status: string }[];
  expect(linhas).toHaveLength(1);
  return linhas[0]!.status;
}

test("a Stripe recusa o estorno: a dona vê o aviso e a cobrança segue paga", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await comoDona(browser, async (page) => {
    const detalhe = await seloDoPagamento(page);
    await soEste(detalhe, "Pago online");
    const { status } = await confirmarEstorno(page, detalhe);
    expect(status, "recusa da Stripe").toBe(409);
    await expect(page.getByText(AVISO_DE_ERRO).first()).toBeVisible({ timeout: 30_000 });
    await soEste(detalhe, "Pago online");
    await expect(detalhe.getByRole("button", { name: "Estornar", exact: true })).toBeVisible({
      timeout: 30_000,
    });
  });
  writeFileSync(requireE2EEnv("E2E_FALHA_MARCA"), `recusa:${TOKEN}`);
});

test("a resposta da Stripe se perde: a cobrança segue paga até o segundo clique, que conclui o mesmo estorno", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  await comoDona(browser, async (page) => {
    const detalhe = await seloDoPagamento(page);
    await soEste(detalhe, "Pago online");
    const primeiro = await confirmarEstorno(page, detalhe);
    expect(primeiro.status, "resposta perdida: a rota pede para repetir").toBe(503);
    await expect(page.getByText(AVISO_DE_ERRO).first()).toBeVisible({ timeout: 30_000 });
    // entre os cliques: nada de "Estornado" antes da hora, na tela e no banco
    await soEste(detalhe, "Pago online");
    expect(await statusNoBanco()).toBe("PAID");
    // o segundo clique, no MESMO painel: a mesma chave de idempotência
    const segundo = await confirmarEstorno(page, detalhe);
    // a chave existe (sem ela a comparação passaria com dois cabeçalhos ausentes) e
    // é a mesma nos dois cliques
    expect(primeiro.chave.length, "o painel manda a chave de idempotência").toBeGreaterThan(8);
    expect(segundo.chave, "o painel repete com a mesma chave").toBe(primeiro.chave);
    expect(segundo.status, "o segundo clique conclui").toBe(200);
    await expect(
      page.getByText(/Estorno feito\. O valor volta para o cliente/).first(),
    ).toBeVisible({ timeout: 30_000 });
    await soEste(detalhe, "Estornado");
    expect(await statusNoBanco()).toBe("REFUNDED");
  });
  writeFileSync(requireE2EEnv("E2E_FALHA_MARCA"), `incerto:${TOKEN}`);
});
