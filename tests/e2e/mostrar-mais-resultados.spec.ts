/**
 * "Mostrar mais resultados" em /sou-cliente (R58 F0.3), no navegador e com banco: os três lotes de
 * uma cidade com 45 estabelecimentos, sem repetir nem pular, com o foco no primeiro que chegou; a
 * volta de um estabelecimento para a lista aberta onde estava; e o link antigo com ?pagina=.
 * Só lê. A cidade vem de tests/e2e/fixtures/busca-com-muitas-lojas.sql, que o roteiro
 * agendamento-banco-local.sh põe antes e tira depois.
 */
import { expect, test, type Page } from "@playwright/test";

import { abrirContexto, carregarTela, conferirAxe, TEMAS, type Largura } from "./support/axe";

test.skip(!process.env.E2E_BOOK_TOKEN, "sem a fixture do agendamento");
const LISTA = "/sou-cliente?uf=DF&cidade=Vila%20dos%20Lotes";
const TITULO = /Encontre onde agendar/;
const GUARDADO = "brizu-lista-aberta";
/** A altura volta com folga para fonte e imagem que assentam depois; um cartão tem mais que isto. */
const TOLERANCIA_PX = 60;
const TELAS: Largura[] = [
  { nome: "390 × 700", width: 390, height: 700, celular: true },
  { nome: "1280 × 800", width: 1280, height: 800, celular: false },
];

const lojas = (page: Page) => page.getByRole("heading", { level: 2, name: /^Lote \d\d$/ });
const botao = (page: Page) => page.getByRole("button", { name: "Mostrar mais resultados" });
const nomes = (de: number, ate: number) =>
  Array.from({ length: ate - de + 1 }, (_, i) => `Lote ${String(de + i).padStart(2, "0")}`);

for (const l of TELAS) {
  for (const tema of TEMAS) {
    test(`três lotes até o fim: ${l.nome}, ${tema}`, async ({ browser }) => {
      const ctx = await abrirContexto(browser, l, tema);
      try {
        const page = await ctx.newPage();
        await carregarTela(page, LISTA, TITULO, tema);
        await expect(lojas(page)).toHaveText(nomes(1, 20));
        const endereco = page.url();

        await botao(page).click();
        await expect(lojas(page)).toHaveText(nomes(1, 40));
        await expect(page.getByText("Mais 20 estabelecimentos. 40 na lista.")).toBeAttached();
        await expect(page.locator("li:focus"), "o foco vai para a primeira nova").toContainText(
          "Lote 21",
        );
        await conferirAxe(page, `/sou-cliente com dois lotes ${l.nome} ${tema}`);

        await botao(page).click();
        await expect(lojas(page)).toHaveText(nomes(1, 45));
        await expect(botao(page)).toHaveCount(0);
        await expect(
          page.getByText("Você viu todos os estabelecimentos desta busca."),
        ).toBeVisible();
        expect(page.url(), "o endereço não ganha parâmetro").toBe(endereco);
      } finally {
        await ctx.close();
      }
    });
  }

  test(`voltar de um estabelecimento: a lista reabre onde estava, ${l.nome}`, async ({
    browser,
  }) => {
    const ctx = await abrirContexto(browser, l, "light");
    try {
      const page = await ctx.newPage();
      await carregarTela(page, LISTA, TITULO, "light");
      await botao(page).click();
      await expect(lojas(page)).toHaveCount(40);
      const cartao = page.getByRole("listitem").filter({ hasText: "Lote 33" });
      const sair = cartao.getByRole("link", { name: /Reivindicar perfil/ });
      await sair.scrollIntoViewIfNeeded();
      const topo = () => cartao.evaluate((e) => e.getBoundingClientRect().top);
      const antes = await topo();
      await sair.click();
      await expect(page).toHaveURL(/\/reivindicar\/ci-semente-lote-33$/);

      await page.goBack();
      await expect(lojas(page)).toHaveText(nomes(1, 40));
      await expect
        .poll(async () => Math.abs((await topo()) - antes), "na altura em que a pessoa saiu")
        .toBeLessThanOrEqual(TOLERANCIA_PX);
      const guardado = await page.evaluate((c) => sessionStorage.getItem(c), GUARDADO);
      expect(JSON.parse(guardado ?? "null"), "na aba, só a quantidade e um resumo").toEqual({
        chave: expect.stringMatching(/^[0-9a-f]{64}$/),
        lotes: 2,
      });

      // a mesma busca aberta de novo é outra visita: começa do começo
      await page.goto("/sou-cliente");
      await page.goto(LISTA);
      await expect(botao(page)).toBeVisible();
      // dá tempo de uma volta indevida aparecer; conexão que fica aberta não reprova o teste
      await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
      await expect(lojas(page)).toHaveCount(20);
    } finally {
      await ctx.close();
    }
  });
}

test("link antigo com ?pagina=3 abre do começo", async ({ browser }) => {
  const ctx = await abrirContexto(browser, TELAS[0]!, "light");
  try {
    const page = await ctx.newPage();
    await carregarTela(page, `${LISTA}&pagina=3`, TITULO, "light");
    await expect(lojas(page)).toHaveText(nomes(1, 20));
  } finally {
    await ctx.close();
  }
});
