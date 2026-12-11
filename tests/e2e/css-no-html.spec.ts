import { brotliCompressSync } from "node:zlib";
import { test, expect } from "@playwright/test";

/**
 * O CSS da rota vem dentro do HTML do servidor (G6 item 9, alvo 1): a primeira
 * pintura não espera uma folha de estilo. Roda contra o artefato de produção, sem
 * banco (CI: job contraste-e2e). Se alguém voltar a ligar a folha por link, tirar
 * o inlineCss ou inchar o CSS, falha antes de a página ficar mais lenta.
 */
const ROTAS = ["/", "/planos", "/funcionalidades"];
/** Bytes do HTML comprimido (brotli): hoje ~30-40 KB; o dobro já é custo oculto. */
const ORCAMENTO_DO_HTML_BR = 60_000;

for (const rota of ROTAS) {
  test(`${rota}: o CSS vem no <head>, sem folha de estilo bloqueante`, async ({ request }) => {
    const resposta = await request.get(rota);
    expect(resposta.status()).toBe(200);
    const html = await resposta.text();
    const fimDoHead = html.indexOf("</head>");
    expect(fimDoHead).toBeGreaterThan(0);
    const head = html.slice(0, fimDoHead);
    // a folha inteira (soma do texto dos <style>), e dentro do <head>
    const css = [...head.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].reduce(
      (total, m) => total + m[1]!.length,
      0,
    );
    expect(css).toBeGreaterThan(50_000);
    expect(css).toBeLessThan(300_000); // hoje ~160 KB: o dobro já é custo em toda visita
    // nenhuma folha por link, em qualquer grafia, nem preload de estilo
    expect(html).not.toMatch(/<link\b[^>]*\brel\s*=\s*["']?[^"'>]*stylesheet/i);
    expect(html).not.toMatch(/<link\b[^>]*\bas\s*=\s*["']?\s*style/i);
    expect(brotliCompressSync(Buffer.from(html)).length).toBeLessThan(ORCAMENTO_DO_HTML_BR);
  });
}

test("depois de hidratar e navegar, nenhuma folha é baixada nem o CSS se duplica", async ({
  page,
}) => {
  const folhas: string[] = [];
  page.on("request", (r) => {
    if (r.resourceType() === "stylesheet") folhas.push(r.url());
  });
  await page.goto("/planos");
  await page.waitForLoadState("networkidle");
  const medir = () =>
    page.evaluate(() => ({
      estilos: document.querySelectorAll("style").length,
      links: document.querySelectorAll("link[rel=stylesheet]").length,
      fundo: getComputedStyle(document.body).backgroundColor,
    }));
  const antes = await medir();
  expect(antes.links).toBe(0);
  expect(antes.fundo).not.toBe("rgba(0, 0, 0, 0)"); // o CSS foi aplicado

  await page.locator("a[href^='/']:not([href='/planos']):visible").first().click();
  await page.waitForLoadState("networkidle");
  const depois = await medir();
  expect(depois.links).toBe(0);
  expect(depois.estilos).toBeLessThanOrEqual(antes.estilos);
  expect(folhas).toEqual([]);
});
