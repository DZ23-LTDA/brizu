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

/**
 * O CSS vem no HTML e NUNCA volta por link. Antes, todo import dinâmico cujo fecho
 * alcançava o pedaço dono da folha fazia o auxiliar de pré-carga do Vite inserir
 * <link rel="stylesheet"> depois de hidratar: a folha (~160 KB) era baixada de novo
 * em /login, /agendar, na página da loja e no painel, onde este spec não olhava
 * (scripts/vite/sem-css-no-import-dinamico.ts tira o .css dessas listas).
 *
 * Telas que este artefato serve sem banco e sem sessão: /login (formulário com
 * imports sob demanda), /reset-password (rota `ssr: false`: prova que a casca que o
 * servidor manda também traz o CSS), /sem-acesso, /faq e /contato. As telas que leem
 * o banco (/agendar/<loja>, a página da loja) e o painel ficam para os jobs com banco.
 */
const TELAS_SEM_FOLHA = ["/login", "/reset-password", "/sem-acesso", "/faq", "/contato"];

for (const rota of TELAS_SEM_FOLHA) {
  test(`${rota}: depois dos imports sob demanda, nenhum <link> de estilo nem pedido de .css`, async ({
    page,
  }) => {
    const pedidosDeCss: string[] = [];
    page.on("request", (r) => {
      if (r.resourceType() === "stylesheet" || /\.css(?:[?#]|$)/.test(new URL(r.url()).pathname))
        pedidosDeCss.push(r.url());
    });
    const resposta = await page.goto(rota);
    expect(resposta?.status()).toBe(200);
    // o HTML que o servidor mandou já traz a folha inteira (também na rota sem SSR)
    const html = (await resposta?.text()) ?? "";
    const cssNoHtml = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].reduce(
      (total, m) => total + m[1]!.length,
      0,
    );
    expect(cssNoHtml).toBeGreaterThan(50_000);
    await page.waitForLoadState("networkidle");
    // rolar dispara o que carrega ao aparecer na tela
    await page.evaluate(async () => {
      for (let y = 0; y <= document.body.scrollHeight; y += 400) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 50));
      }
    });
    await page.waitForLoadState("networkidle");
    const medida = await page.evaluate(() => ({
      links: document.querySelectorAll("link[rel~=stylesheet]").length,
      fundo: getComputedStyle(document.body).backgroundColor,
      fonte: getComputedStyle(document.body).fontFamily,
    }));
    expect(medida.links).toBe(0);
    expect(pedidosDeCss).toEqual([]);
    // o CSS embutido está valendo: fundo do tema e a família do texto
    expect(medida.fundo).not.toBe("rgba(0, 0, 0, 0)");
    expect(medida.fonte).toMatch(/Inter/);
  });
}

test("de /login para a home pelo app, a folha continua sem link e o estilo continua aplicado", async ({
  page,
}) => {
  const pedidosDeCss: string[] = [];
  page.on("request", (r) => {
    if (r.resourceType() === "stylesheet") pedidosDeCss.push(r.url());
  });
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  const estilosAntes = await page.evaluate(() => document.querySelectorAll("style").length);
  // navegação do app (sem recarregar o documento): o estilo é o que já estava na página
  // destino fixo: a marca no topo do /login leva à home
  await page.locator("a[href='/']:visible").first().click();
  await page.waitForURL((u) => u.pathname === "/");
  await page.waitForLoadState("networkidle");
  const medida = await page.evaluate(() => {
    const titulo = document.querySelector("h1");
    return {
      links: document.querySelectorAll("link[rel~=stylesheet]").length,
      estilos: document.querySelectorAll("style").length,
      fundo: getComputedStyle(document.body).backgroundColor,
      fonte: getComputedStyle(document.body).fontFamily,
      // estilo de um elemento da tela de destino, não só do <body>
      tamanhoDoTitulo: titulo ? parseFloat(getComputedStyle(titulo).fontSize) : 0,
    };
  });
  expect(medida.links).toBe(0);
  expect(pedidosDeCss).toEqual([]);
  expect(medida.estilos).toBeLessThanOrEqual(estilosAntes);
  expect(medida.fundo).not.toBe("rgba(0, 0, 0, 0)");
  expect(medida.fonte).toMatch(/Inter/);
  // sem a folha, o h1 da home sairia no padrão do navegador (32 px); com ela, 36 px ou mais
  expect(medida.tamanhoDoTitulo).toBeGreaterThanOrEqual(35);
});
