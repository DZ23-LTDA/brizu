import { test, expect, type Page } from "@playwright/test";
import { LOJA, PROFISSIONAL, SERVICO } from "./support/agendamento";
import { vigiar, type Vigia } from "./support/rede-parada";

// precisa da loja da fixture: scripts/e2e/agendamento-banco-local.sh (PC e CI)
test.skip(!process.env.E2E_BOOK_TOKEN, "sem a fixture do agendamento");

/**
 * O CSS vem no HTML e não volta por link nas telas que leem o banco: o /agendar da
 * loja e a página da loja, no celular. Era aqui que o defeito pesava: quem estava
 * agendando baixava de novo a folha inteira (~160 KB) quando os pedaços sob demanda
 * chegavam (scripts/vite/sem-css-no-import-dinamico.ts tira o .css dessas listas).
 * O css-no-html.spec.ts mede as telas sem banco; este, as com banco. Não reserva nada.
 */
test.describe.configure({ timeout: 120_000 });

/** Abre a rota e confere que a folha inteira veio dentro do HTML do servidor. */
async function abrir(page: Page, rota: string) {
  const resposta = await page.goto(rota);
  expect(resposta?.status(), rota).toBe(200);
  const html = (await resposta?.text()) ?? "";
  const cssNoHtml = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].reduce(
    (total, m) => total + m[1]!.length,
    0,
  );
  expect(cssNoHtml, `${rota}: CSS dentro do HTML`).toBeGreaterThan(50_000);
  expect(html, `${rota}: sem folha por link no HTML`).not.toMatch(
    /<link\b[^>]*\brel\s*=\s*["']?[^"'>]*stylesheet/i,
  );
  await page.waitForLoadState("networkidle");
}

/** Rola a página inteira (o que carrega ao aparecer na tela) e espera a rede parar. */
async function rolarTudo(page: Page, vigia: Vigia) {
  await page.evaluate(async () => {
    for (let y = 0; y <= document.body.scrollHeight; y += 400) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 50));
    }
  });
  await vigia.redeParada();
}

async function conferir(page: Page, pedidos: string[], onde: string) {
  const medida = await page.evaluate(() => ({
    links: document.querySelectorAll("link[rel~=stylesheet]").length,
    fundo: getComputedStyle(document.body).backgroundColor,
    fonte: getComputedStyle(document.body).fontFamily,
  }));
  expect(medida.links, `${onde}: <link rel=stylesheet> no documento`).toBe(0);
  expect(pedidos, `${onde}: pedidos de .css`).toEqual([]);
  // o CSS embutido está valendo: fundo do tema e a família do texto
  expect(medida.fundo, onde).not.toBe("rgba(0, 0, 0, 0)");
  expect(medida.fonte, onde).toMatch(/Inter/);
}

test("celular, /agendar da loja: escolher serviço e profissional não baixa folha de estilo", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const vigia = vigiar(page);
  await abrir(page, `/agendar/${LOJA}`);
  await vigia.redeParada();
  await conferir(page, vigia.pedidos, "ao abrir");
  // avançar no agendamento dispara os pedaços sob demanda das etapas
  await page.getByText(SERVICO).first().click();
  await page.getByText(PROFISSIONAL).first().click();
  await expect(page.getByRole("heading", { name: /escolha a data/i })).toBeVisible({
    timeout: 30_000,
  });
  await rolarTudo(page, vigia);
  await conferir(page, vigia.pedidos, "na etapa da data");
});

test("celular, página da loja: rolar até o fim não baixa folha de estilo", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const vigia = vigiar(page);
  await abrir(page, `/${LOJA}`);
  // as avaliações e o resto da página chegam sob demanda, ao rolar
  await rolarTudo(page, vigia);
  await conferir(page, vigia.pedidos, "depois de rolar");
});

test("da página da loja para o /agendar pelo botão de agendar: nenhuma folha no caminho", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const vigia = vigiar(page);
  await abrir(page, `/${LOJA}`);
  // o botão da loja é um link comum: o /agendar chega como documento novo, com o
  // CSS dele no HTML; os pedidos são contados nas duas páginas
  await page.locator(`a[href^='/agendar/${LOJA}']:visible`).first().click();
  await page.waitForURL((u) => u.pathname.startsWith(`/agendar/${LOJA}`));
  await page.waitForLoadState("networkidle");
  await vigia.redeParada();
  await conferir(page, vigia.pedidos, "no /agendar, vindo da loja");
});
