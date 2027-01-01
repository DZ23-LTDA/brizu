/**
 * A busca que pergunta a cidade (/sou-cliente, R58 F0.2), no navegador e com banco: escolher a
 * cidade e ver a lista, voltar e ver "Continuar em X" já na primeira pintura, sem salto de
 * layout, a lista de sugestões que flutua sem empurrar a página e cabe numa janela baixa, e a
 * localização recusada. Só lê: a cidade é a das lojas da semente
 * (scripts/ci/semear-banco-descartavel.sql). Roda no roteiro agendamento-banco-local.sh.
 */
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { descreverDeslocamentos, piorJanela, type Deslocamento } from "../support/deslocamentos";
import { abrirContexto, carregarTela, conferirAxe, TEMAS, type Largura } from "./support/axe";

const CHAVE = "brizu:cidade-da-busca";
const LEMBRADA = JSON.stringify({ uf: "DF", cidade: "Brasília" });
test.skip(!process.env.E2E_BOOK_TOKEN, "sem a fixture do agendamento");
// o nome da loja traz o token desta execução: prova de que a lista lê este banco
const NOME_DA_LOJA = new RegExp(process.env.E2E_BOOK_TOKEN!);
const TELAS: Largura[] = [
  { nome: "390 × 700", width: 390, height: 700, celular: true },
  { nome: "1280 × 800", width: 1280, height: 800, celular: false },
];
/** O mesmo limite do cls-paginas: a meta é não deslocar. */
const LIMITE_DO_CLS = 0.01;
/** A mascote entra aos 3 s; a medida fecha depois dela. */
const ASSENTA_MS = 6_000;

const campo = (page: Page) => page.getByRole("combobox", { name: /^(Sua|Outra) cidade$/ });
const continuar = (page: Page) => page.getByRole("link", { name: "Continuar em Brasília, DF" });
const painel = (page: Page) =>
  page.getByRole("listbox", { name: "Cidades sugeridas" }).locator("..");
const brasilia = (page: Page) =>
  page.getByRole("option", { name: "Brasília, Distrito Federal", exact: true });

const lembrar = (ctx: BrowserContext) =>
  ctx.addInitScript(([chave, valor]) => localStorage.setItem(chave!, valor!), [CHAVE, LEMBRADA]);

/** Distância do topo do DOCUMENTO: não muda quando a página só rola. */
const alturaNaPagina = (page: Page, nome: string) =>
  page
    .getByRole("button", { name: nome })
    .evaluate((e) => Math.round(e.getBoundingClientRect().top + window.scrollY));

/** Abre a tela com o observador ligado desde o começo e devolve os deslocamentos até assentar. */
async function medirDeslocamentos(ctx: BrowserContext, caminho: string) {
  await ctx.addInitScript(() => {
    const lista: Deslocamento[] = [];
    (window as unknown as { __saltos: Deslocamento[] }).__saltos = lista;
    new PerformanceObserver((registro) => {
      for (const e of registro.getEntries() as (PerformanceEntry & {
        value: number;
        hadRecentInput: boolean;
        sources?: { node: Node | null; previousRect: DOMRect; currentRect: DOMRect }[];
      })[]) {
        const r = (d: DOMRect) => ({ x: d.x, y: d.y, largura: d.width, altura: d.height });
        lista.push({
          valor: e.value,
          instante: e.startTime,
          entradaRecente: e.hadRecentInput,
          fontes: (e.sources ?? []).map((f) => ({
            seletor: f.node?.nodeName ?? "(sem nó)",
            texto: (f.node?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 50),
            antes: r(f.previousRect),
            depois: r(f.currentRect),
          })),
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  const page = await ctx.newPage();
  const resposta = await page.goto(caminho);
  expect(resposta?.status(), `${caminho} respondeu`).toBe(200);
  // assentar é tempo: o que entra tarde (fontes, mascote) não avisa que terminou
  await page.waitForTimeout(ASSENTA_MS);
  const saltos = await page.evaluate(
    () => (window as unknown as { __saltos: Deslocamento[] }).__saltos,
  );
  return { page, saltos };
}

for (const l of TELAS) {
  for (const tema of TEMAS) {
    test(`escolher a cidade e voltar: ${l.nome}, ${tema}`, async ({ browser }) => {
      const ctx = await abrirContexto(browser, l, tema);
      try {
        const page = await ctx.newPage();
        await carregarTela(page, "/sou-cliente", /Encontre onde agendar/, tema);
        await expect(continuar(page), "primeira visita: nada a continuar").toHaveCount(0);

        const antes = await alturaNaPagina(page, "Usar minha localização");
        await campo(page).click();
        await campo(page).pressSequentially("bras");
        await expect(brasilia(page)).toBeVisible();
        expect(
          await alturaNaPagina(page, "Usar minha localização"),
          "a lista flutua: o que está abaixo do campo não se mexe",
        ).toBe(antes);
        await expect(brasilia(page), "a sugestão aparece inteira").toBeInViewport({ ratio: 1 });
        expect(
          await painel(page).evaluate((e) => Math.ceil(e.getBoundingClientRect().bottom)),
          "a lista não é cortada pelo fim da janela",
        ).toBeLessThanOrEqual(l.height);
        await conferirAxe(page, `/sou-cliente sugestões abertas ${l.nome} ${tema}`);

        // Esc recolhe a lista sem tirar o foco nem o que foi digitado; a seta mostra de novo
        await page.keyboard.press("Escape");
        await expect(painel(page)).toBeHidden();
        await expect(campo(page)).toBeFocused();
        await expect(campo(page)).toHaveValue("bras");
        await page.keyboard.press("ArrowDown");
        await expect(brasilia(page)).toBeVisible();
        await expect(campo(page)).toBeFocused();

        await brasilia(page).click();
        await expect(page).toHaveURL(/[?&]uf=DF(&|$)/);
        await expect(page.getByText("Estabelecimentos em Brasília, DF")).toBeVisible();
        await expect(page.getByText(NOME_DA_LOJA).first()).toBeVisible();
        expect(
          JSON.parse((await page.evaluate((c) => localStorage.getItem(c), CHAVE)) ?? "null"),
          "no aparelho ficam só o estado e a cidade",
        ).toEqual({ uf: "DF", cidade: "Brasília" });

        await carregarTela(page, "/sou-cliente?q=Corte", /^Corte em qual cidade\?$/, tema);
        await expect(continuar(page)).toBeVisible();
        await conferirAxe(page, `/sou-cliente com cidade lembrada ${l.nome} ${tema}`);
        await continuar(page).click();
        await expect(page.getByText("Estabelecimentos em Brasília, DF")).toBeVisible();
        const url = new URL(page.url());
        expect(url.searchParams.get("q"), "o termo segue junto").toBe("Corte");
      } finally {
        await ctx.close();
      }
    });
  }

  for (const volta of [false, true]) {
    test(`sem salto de layout, ${volta ? "com cidade lembrada" : "primeira visita"}: ${l.nome}`, async ({
      browser,
    }) => {
      const ctx = await abrirContexto(browser, l, "light");
      try {
        if (volta) await lembrar(ctx);
        const { page, saltos } = await medirDeslocamentos(ctx, "/sou-cliente?q=Corte");
        await expect(continuar(page)).toHaveCount(volta ? 1 : 0);
        expect(piorJanela(saltos).cls, descreverDeslocamentos(saltos)).toBeLessThanOrEqual(
          LIMITE_DO_CLS,
        );
      } finally {
        await ctx.close();
      }
    });
  }
}

test("'Continuar em X' já está no HTML pintado, antes de o React carregar", async ({ browser }) => {
  // sem service worker, para o bloqueio dos arquivos de script valer para todos
  const ctx = await abrirContexto(browser, TELAS[0]!, "light", { serviceWorkers: "block" });
  try {
    await lembrar(ctx);
    // só os scripts escritos no HTML rodam: nenhum arquivo de script chega
    await ctx.route("**/*", (rota) =>
      rota.request().resourceType() === "script" ? rota.abort() : rota.fallback(),
    );
    const page = await ctx.newPage();
    // o termo e o serviço vêm da busca que o servidor validou, não da URL crua
    await page.goto("/sou-cliente?q=Corte&servico=Barba&intruso=1");
    await expect(continuar(page)).toBeVisible();
    const href = new URL((await continuar(page).getAttribute("href"))!, "http://x");
    expect(href.pathname).toBe("/sou-cliente");
    expect(Object.fromEntries(href.searchParams)).toEqual({
      q: "Corte",
      uf: "DF",
      cidade: "Brasília",
      servico: "Barba",
    });
    const acordou = await page
      .locator("h1")
      .first()
      .evaluate((h) => Object.keys(h).some((k) => k.startsWith("__react")));
    expect(acordou, "o React não pode ter carregado nesta prova").toBe(false);
  } finally {
    await ctx.close();
  }
});

test("janela baixa: a lista de sugestões aberta no fim da tela aparece inteira", async ({
  browser,
}) => {
  // 390 × 420: a altura que sobra com o teclado do celular aberto
  const l: Largura = { nome: "390 × 420", width: 390, height: 420, celular: true };
  const ctx = await abrirContexto(browser, l, "light");
  try {
    const page = await ctx.newPage();
    await carregarTela(page, "/sou-cliente", /Encontre onde agendar/, "light");
    // se o campo já couber mais acima, a janela encolhe até ele ficar no fim dela
    const noDocumento = await campo(page).evaluate(
      (e) => e.getBoundingClientRect().bottom + window.scrollY,
    );
    const altura = Math.min(l.height, Math.ceil(noDocumento) + 20);
    await page.setViewportSize({ width: l.width, height: altura });
    // o campo encostado no fim da janela: sem rolar, a lista abriria fora dela
    await campo(page).evaluate((e) => {
      e.scrollIntoView({ block: "end" });
      (e as HTMLElement).focus({ preventScroll: true });
    });
    const fimDoCampo = await campo(page).evaluate((e) => e.getBoundingClientRect().bottom);
    expect(fimDoCampo, "o cenário: o campo está no fim da janela").toBeGreaterThan(altura - 60);
    await page.keyboard.type("bras");
    await expect(brasilia(page)).toBeVisible();
    await expect
      .poll(() => painel(page).evaluate((e) => Math.ceil(e.getBoundingClientRect().bottom)))
      .toBeLessThanOrEqual(altura);
    expect(await painel(page).evaluate((e) => e.getBoundingClientRect().top)).toBeGreaterThan(0);
    // e a opção não está cortada por dentro da lista: inteira à vista, contando os recortes
    await expect(brasilia(page)).toBeInViewport({ ratio: 1 });
  } finally {
    await ctx.close();
  }
});

test("localização recusada: volta para o campo, com o aviso, e a busca segue", async ({
  browser,
}) => {
  const ctx = await abrirContexto(browser, TELAS[0]!, "light");
  try {
    // a recusa de verdade depende do navegador sem janela: aqui ela é a resposta combinada
    await ctx.addInitScript(() => {
      navigator.geolocation.getCurrentPosition = (_ok, falhou) =>
        falhou?.({
          code: 1,
          message: "negada",
          PERMISSION_DENIED: 1,
          POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3,
        } as GeolocationPositionError);
    });
    const page = await ctx.newPage();
    await carregarTela(page, "/sou-cliente", /Encontre onde agendar/, "light");
    await page.getByRole("button", { name: "Usar minha localização" }).click();
    await expect(page.getByText(/^Você não liberou a localização\./)).toBeVisible();
    await expect(page.getByRole("button", { name: "Tentar a localização de novo" })).toBeVisible();
    await expect(campo(page)).toBeFocused();
    await page.keyboard.type("bras");
    await expect(brasilia(page)).toBeVisible();
    expect(await page.evaluate((c) => localStorage.getItem(c), CHAVE)).toBeNull();
  } finally {
    await ctx.close();
  }
});
