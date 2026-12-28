/**
 * 1.217: as quatro telas públicas do cliente (buscar, página do estabelecimento, agendar e pagar o
 * sinal) em 320 x 256 px, que é um computador de 1280 x 1024 com zoom de 400%: o primeiro Tab é
 * "Pular para o conteúdo" e leva o foco ao <main>, e nada rola para os lados. No pagamento, o
 * prazo vence com o relógio do navegador simulado; a API é respondida aqui, sem cobrança nenhuma.
 */
import { expect, test, type Page } from "@playwright/test";

import { abrirContexto } from "./support/axe";

const CELULAR_COM_ZOOM = { nome: "320x256", width: 320, height: 256, celular: false } as const;
const LOJA = "ci-semente-loja-a";
const PAGAMENTO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

test.describe.configure({ timeout: 180_000 });

async function pularDoTopo(page: Page) {
  // só depois de hidratada: antes disso o clique no link não move o foco
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  await page.keyboard.press("Tab");
  const pular = page.getByRole("link", { name: "Pular para o conteúdo" });
  await expect(pular).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("main").first()).toBeFocused();
  const sobra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(sobra, "rolagem para os lados").toBeLessThanOrEqual(0);
}

for (const [nome, caminho] of [
  ["buscar", "/sou-cliente"],
  ["estabelecimento", `/${LOJA}`],
  ["agendar", `/agendar/${LOJA}`],
] as const)
  test(`teclado e zoom de 400%: ${nome}`, async ({ browser }) => {
    const ctx = await abrirContexto(browser, CELULAR_COM_ZOOM, "light");
    const page = await ctx.newPage();
    try {
      await page.goto(caminho, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeAttached({
        timeout: 90_000,
      });
      await pularDoTopo(page);
      if (nome === "agendar") {
        await page.locator("main").getByRole("button", { name: /R\$/ }).first().press("Enter");
        const resumo = page.getByRole("region", { name: "Resumo do agendamento" });
        await expect(resumo).toBeVisible({ timeout: 30_000 });
        expect(await resumo.evaluate((e) => getComputedStyle(e).position)).toBe("static");
      }
    } finally {
      await ctx.close();
    }
  });

test("teclado, zoom de 400% e o prazo do sinal vencendo: pagamento", async ({ browser }) => {
  const ctx = await abrirContexto(browser, CELULAR_COM_ZOOM, "light", { serviceWorkers: "block" });
  const page = await ctx.newPage();
  try {
    const inicio = Date.parse("2026-12-09T13:00:00Z");
    const fim = inicio + 6 * 60_000;
    let agora = inicio;
    await page.clock.install({ time: inicio });
    await page.addInitScript((p) => {
      sessionStorage.setItem(`brizu:pagamento:${p}`, "token-e2e");
      sessionStorage.setItem(
        `brizu:pagamento:loja:p:${p}`,
        JSON.stringify({ slug: "ci-semente-loja-a", nome: "Loja da semente" }),
      );
    }, PAGAMENTO);
    await page.route("**/api/public/agendamento-pagamento", (rota) =>
      rota.fulfill({
        json: {
          ok: true,
          data: {
            situacao: "pendente",
            reservadoAte: new Date(fim).toISOString(),
            agora: new Date(agora).toISOString(),
            nadaCobrado: true,
          },
        },
      }),
    );
    const passar = async (segundos: number) => {
      agora += segundos * 1000;
      await page.clock.runFor(segundos * 1000);
    };
    await page.goto(`/agendamento/pagamento?p=${PAGAMENTO}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: "Pagar agora" })).toBeVisible({
      timeout: 90_000,
    });
    await pularDoTopo(page);
    const fala = page.getByRole("status").filter({ hasText: /pagar/ });
    await expect(fala).toContainText("Faltam 6 minutos");
    await passar(70);
    await expect(fala).toContainText("Faltam 5 minutos");
    await passar(245);
    await expect(fala).toContainText("Falta 1 minuto");
    await passar(60);
    await expect(fala).toContainText("Nada foi cobrado");
    const outro = page.getByRole("link", { name: "Escolher outro horário" });
    await outro.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/agendar/${LOJA}$`));
  } finally {
    await ctx.close();
  }
});
