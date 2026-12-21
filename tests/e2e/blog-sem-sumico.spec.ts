import { test, expect, type Page } from "@playwright/test";

/*
 * O /blog não pode sumir enquanto carrega (dimensão 5, achado da F2).
 * Antes, o componente suspendia na hidratação: a página inteira, cabeçalho
 * junto, sumia por 0,4–1,2 s enquanto o navegador buscava categorias e posts
 * de novo. Aqui a resposta dessas consultas atrasa 1,5 s e um gravador conta,
 * a cada quadro, se o cabeçalho saiu da tela depois de aparecer.
 */

const CONSULTAS_DO_BLOG = "**/rest/v1/blog_public_*";
const ATRASO_MS = 1_500;

async function atrasarConsultasDoBlog(page: Page): Promise<string[]> {
  const pedidos: string[] = [];
  await page.route(CONSULTAS_DO_BLOG, async (rota) => {
    pedidos.push(new URL(rota.request().url()).pathname);
    await new Promise((ok) => setTimeout(ok, ATRASO_MS));
    await rota.continue().catch(() => undefined); // a página pode ter navegado
  });
  return pedidos;
}

/** Conta, a cada quadro, as vezes em que o cabeçalho sumiu depois de aparecer. */
async function gravarSumicoDoCabecalho(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __sumicos: number; __viuCabecalho: boolean };
    w.__sumicos = 0;
    w.__viuCabecalho = false;
    const quadro = () => {
      const cabecalho = document.querySelector("header");
      const visivel = !!cabecalho && cabecalho.getClientRects().length > 0;
      if (visivel) w.__viuCabecalho = true;
      else if (w.__viuCabecalho) w.__sumicos += 1;
      requestAnimationFrame(quadro);
    };
    requestAnimationFrame(quadro);
  });
}

const sumicos = (page: Page) =>
  page.evaluate(() => (window as unknown as { __sumicos: number }).__sumicos);

test.describe("/blog sem sumiço da página", () => {
  test("abrir o /blog: o cabeçalho não sai da tela enquanto os dados chegam", async ({ page }) => {
    const pedidos = await atrasarConsultasDoBlog(page);
    await gravarSumicoDoCabecalho(page);
    await page.goto("/blog", { waitUntil: "load" });
    await expect(page.locator("header").first()).toBeVisible();
    // passa do atraso inteiro: qualquer busca no navegador já teria voltado
    await page.waitForTimeout(ATRASO_MS + 1_000);
    expect(await sumicos(page), "quadros sem o cabeçalho").toBe(0);
    // os dados vêm do servidor: a hidratação não busca nada de novo no navegador
    expect(pedidos, "consultas do blog feitas pelo navegador").toEqual([]);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  test("chegar ao /blog pelo menu: cabeçalho fica, só a lista mostra o carregando", async ({
    page,
  }) => {
    await page.goto("/sobre", { waitUntil: "load" });
    await atrasarConsultasDoBlog(page);
    await page.evaluate(() => {
      const w = window as unknown as { __sumicos: number };
      w.__sumicos = 0;
      const quadro = () => {
        const cabecalho = document.querySelector("header");
        if (!cabecalho || cabecalho.getClientRects().length === 0) w.__sumicos += 1;
        requestAnimationFrame(quadro);
      };
      requestAnimationFrame(quadro);
    });

    const burger = page.getByRole("button", { name: /menu de navega/i });
    if (await burger.isVisible().catch(() => false)) {
      await expect(async () => {
        if ((await burger.getAttribute("aria-expanded")) !== "true") await burger.click();
        expect(await burger.getAttribute("aria-expanded")).toBe("true");
      }).toPass({ timeout: 6_000 });
    }
    await page
      .getByRole("link", { name: /^blog$/i })
      .first()
      .click();
    await page.waitForURL((u) => new URL(u).pathname.replace(/\/$/, "") === "/blog");

    // durante o atraso: o título da página já está, a lista mostra o esqueleto
    await expect(page.getByTestId("blog-carregando")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // depois: o esqueleto dá lugar à lista (ou ao estado vazio); prazo folgado
    // porque, com a máquina carregada, 4x o atraso já não bastou (2 de 40)
    await expect(page.getByTestId("blog-carregando")).toBeHidden({ timeout: ATRASO_MS * 10 });
    expect(await sumicos(page), "quadros sem o cabeçalho").toBe(0);
  });
});
