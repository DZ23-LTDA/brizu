/**
 * PWA com experiência de aplicativo: manifestos, cor da barra do sistema nos dois
 * temas e comportamento SEM REDE (página de "sem conexão" do service worker e
 * aviso dentro do app).
 *
 * Roda contra o build de produção (o `sw.js` só existe nele) e não precisa de
 * banco: a página offline vem do próprio service worker, e as rotas pedidas sem
 * rede nunca chegam ao servidor. O registro do service worker é feito aqui (no
 * app ele fica desligado em localhost, para não atrapalhar o desenvolvimento).
 */
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { abrirContexto, conferirAxe, LARGURAS, TEMAS } from "./support/axe";

const COR_CLARA = "#F7F4EF";
const COR_ESCURA = "#0E1320";

/** A cor que o navegador usa: a da primeira marca theme-color cujo media casa (ou sem media). */
function corQueVale(page: Page) {
  return page.evaluate(() => {
    const marcas = Array.from(
      document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
    );
    const marca = marcas.find((m) => !m.media || window.matchMedia(m.media).matches);
    return marca?.content ?? null;
  });
}
const TITULO_OFFLINE = "Sem conexão com a internet";

type Manifesto = {
  name?: string;
  short_name?: string;
  description?: string;
  id?: string;
  start_url?: string;
  scope?: string;
  display?: string;
  lang?: string;
  theme_color?: string;
  background_color?: string;
  icons?: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
};

test.describe("manifestos do aplicativo", () => {
  for (const arquivo of ["manifest-site.json", "manifest-app.json", "manifest-admin.json"]) {
    test(`${arquivo}: abre como aplicativo, com nome, cores e ícones corretos`, async ({
      request,
    }) => {
      const res = await request.get(`/${arquivo}`);
      expect(res.status()).toBe(200);
      const m = (await res.json()) as Manifesto;

      expect(m.name, "nome completo").toBeTruthy();
      expect(m.short_name, "nome curto sob o ícone").toBeTruthy();
      expect(
        m.short_name!.length,
        "o nome sob o ícone é cortado acima de ~12 letras",
      ).toBeLessThanOrEqual(12);
      expect(m.description, "descrição na janela de instalação").toBeTruthy();
      expect(m.display, "sem barra do navegador").toBe("standalone");
      expect(m.lang).toBe("pt-BR");
      // cor da barra e da tela de abertura (splash do Android: nome + ícone 512 + background_color)
      expect(m.theme_color).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(m.background_color).toMatch(/^#[0-9A-Fa-f]{6}$/);
      // a página de partida precisa estar dentro do escopo, senão o app abre fora de si
      const escopo = m.scope ?? "/";
      expect(m.start_url, "start_url").toBeTruthy();
      expect(m.start_url!.startsWith(escopo), "start_url dentro do scope").toBe(true);

      const icones = m.icons ?? [];
      for (const tamanho of ["192x192", "512x512"]) {
        for (const finalidade of ["any", "maskable"]) {
          const achado = icones.find(
            (i) => i.sizes === tamanho && (i.purpose ?? "any") === finalidade,
          );
          expect(achado, `ícone ${finalidade} ${tamanho}`).toBeTruthy();
        }
      }
      for (const icone of icones) {
        const r = await request.get(icone.src);
        expect(r.status(), `ícone ausente: ${icone.src}`).toBe(200);
        const corpo = await r.body();
        // PNG de verdade, do tamanho que o manifesto declara (IHDR: bytes 16–23)
        expect(corpo.subarray(1, 4).toString("ascii"), icone.src).toBe("PNG");
        const [largura, altura] = icone.sizes.split("x").map(Number);
        expect(corpo.readUInt32BE(16), `largura de ${icone.src}`).toBe(largura);
        expect(corpo.readUInt32BE(20), `altura de ${icone.src}`).toBe(altura);
      }
    });
  }
});

test.describe("barra do sistema e cabeçalho de aplicativo", () => {
  for (const tema of TEMAS) {
    test(`${tema}: theme-color na cor do tema e marcas do iPhone`, async ({ browser }) => {
      const ctx = await abrirContexto(browser, LARGURAS[0], tema);
      const page = await ctx.newPage();
      await page.goto("/login", { waitUntil: "domcontentloaded" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", tema);

      // as duas marcas do servidor (uma por cor, nenhuma repetida); vale a cor do tema
      const cores = await page
        .locator('meta[name="theme-color"]')
        .evaluateAll((ms) => ms.map((m) => (m as HTMLMetaElement).content));
      expect(new Set(cores).size, "nenhuma cor de theme-color repetida").toBe(cores.length);
      expect(await corQueVale(page)).toBe(tema === "dark" ? COR_ESCURA : COR_CLARA);

      await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute(
        "content",
        "yes",
      );
      await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute(
        "content",
        "Brizu",
      );
      await expect(page.locator('link[rel="apple-touch-icon"]').first()).toHaveAttribute(
        "href",
        /apple-touch-icon\.png$/,
      );
      await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
      await ctx.close();
    });
  }

  test("tema do sistema: a cor da barra acompanha a troca claro/escuro do aparelho", async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ colorScheme: "light" });
    await ctx.addInitScript(() => localStorage.setItem("vite-ui-theme", "system"));
    const page = await ctx.newPage();
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    const cor = () => corQueVale(page);
    await expect.poll(cor).toBe(COR_CLARA);
    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(cor).toBe(COR_ESCURA);
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(cor).toBe(COR_CLARA);
    await ctx.close();
  });
});

/** Registra o service worker de produção e espera ele controlar a página. */
async function instalarServiceWorker(page: Page) {
  // Fora do teste, o app não registra o service worker em localhost (e DESREGISTRA o que achar,
  // src/lib/infra/pwa-register.ts). Aqui o registro é nosso: o app não pode enxergar nem desfazer.
  await page.addInitScript(() => {
    navigator.serviceWorker.getRegistrations = async () => [];
  });
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, {
    timeout: 30_000,
  });
}

/** Erros que o navegador aponta no console (inclui bloqueio de script pelo CSP). */
function vigiarErros(page: Page) {
  const erros: string[] = [];
  page.on("pageerror", (e) => erros.push(e.message));
  page.on("console", (m) => {
    // o 503 da própria página offline aparece no console como "Failed to load resource": é o
    // status que ela tem de ter; bloqueio de script pelo CSP e erros de verdade continuam valendo
    if (m.type() === "error" && !/status of 503/.test(m.text())) erros.push(m.text());
  });
  return erros;
}

const semConexao = (ctx: BrowserContext) => ctx.setOffline(true);

test.describe("sem rede", () => {
  test.describe.configure({ timeout: 120_000 });

  for (const tema of TEMAS) {
    for (const largura of LARGURAS) {
      test(`${tema}, ${largura.nome}: página de sem conexão no /agendar, no painel e na área do cliente`, async ({
        browser,
      }) => {
        const ctx = await abrirContexto(browser, largura, tema);
        const page = await ctx.newPage();
        await instalarServiceWorker(page);
        await semConexao(ctx);
        const erros = vigiarErros(page);

        // tela de agendamento, painel do negócio e área do cliente: todas as
        // navegações sem rede caem na mesma página, nunca no "sem internet" do navegador
        for (const caminho of ["/agendar/loja-de-teste", "/admin", "/app"]) {
          const resposta = await page.goto(caminho, { waitUntil: "domcontentloaded" });
          expect(resposta?.status(), `${caminho} sem rede`).toBe(503);
          expect(new URL(page.url()).pathname).toBe(caminho);
          await expect(page).toHaveTitle("Sem conexão — Brizu");
          await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO_OFFLINE);
          await expect(page.getByRole("link", { name: "Tentar novamente" })).toBeVisible();
          // o ícone vem do cache do service worker: aparece mesmo sem rede
          await expect
            .poll(
              () =>
                page
                  .locator("img")
                  .evaluate((i: HTMLImageElement) => (i.complete ? i.naturalWidth : 0)),
              { message: `${caminho}: ícone da página offline` },
            )
            .toBeGreaterThan(0);
          // nada de dado de loja ou de pessoa: a página é do service worker
          await expect(page.locator("body")).not.toContainText(/loja-de-teste|agenda|cliente/i);
          // o CSP libera só o script da própria página
          expect(resposta?.headers()["content-security-policy"]).toMatch(/script-src 'sha256-/);
          // sem barra de rolagem lateral
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            `${caminho}: rolagem horizontal`,
          ).toBe(true);
        }

        // acessibilidade (axe) e teclado na página de sem conexão
        await conferirAxe(page, `sem conexão ${tema} ${largura.nome}`);
        await page.keyboard.press("Tab");
        const botao = page.getByRole("link", { name: "Tentar novamente" });
        await expect(botao).toBeFocused();
        const contorno = await botao.evaluate((el) => getComputedStyle(el).outlineWidth);
        expect(parseFloat(contorno), "o foco do teclado tem de aparecer").toBeGreaterThanOrEqual(2);

        expect(erros, "nenhum erro de console (nem script bloqueado) na página offline").toEqual(
          [],
        );
        await ctx.close();
      });
    }
  }

  test("tentar novamente sem rede avisa e continua na página; a volta da conexão abre a tela sozinha", async ({
    browser,
  }) => {
    const ctx = await abrirContexto(browser, LARGURAS[0], "light");
    const page = await ctx.newPage();
    await instalarServiceWorker(page);
    await semConexao(ctx);
    await page.goto("/login?origem=teste", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO_OFFLINE);

    // ainda sem rede: o link recarrega a MESMA página (com a consulta) e continua no aviso.
    // O clique só INICIA a navegação: a página antiga continua mostrando o aviso até a nova
    // chegar. Espera o load da página antiga (para não confundir com o dela) e, depois do
    // clique, o load da nova; senão a volta da rede pode chegar enquanto a nova ainda monta.
    await page.waitForLoadState("load");
    await Promise.all([
      page.waitForEvent("load"),
      page.getByRole("link", { name: "Tentar novamente" }).click(),
    ]);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO_OFFLINE);
    expect(new URL(page.url()).search).toBe("?origem=teste");

    // a conexão volta: a página abre sozinha, sem a pessoa tocar em nada
    await ctx.setOffline(false);
    await expect(
      page.getByRole("heading", { level: 1, name: /Acesse sua conta/ }).first(),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(page).not.toHaveTitle(/Sem conexão/);
    await ctx.close();
  });

  test("a rede volta antes de a página offline montar: tenta sozinha, no máximo 3 vezes", async ({
    browser,
  }) => {
    const ctx = await abrirContexto(browser, LARGURAS[0], "light");
    // o aparelho já diz "online" enquanto a requisição ainda falha: o evento "online" passou
    // antes desta página existir, então só a tentativa automática pode trazer a tela de volta
    await ctx.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "onLine", { get: () => true, configurable: true });
    });
    const page = await ctx.newPage();
    await instalarServiceWorker(page);
    await semConexao(ctx);
    const respostas: number[] = [];
    page.on("response", (r) => {
      if (r.request().isNavigationRequest() && r.url().includes("/login"))
        respostas.push(r.status());
    });
    await page.goto("/login?origem=teste", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO_OFFLINE);
    // a rede ainda não voltou: o aviso não pode anunciar "A conexão voltou"
    await expect(page.getByRole("status")).toHaveText("Tentando de novo sozinho…");

    // a página inicial e 3 tentativas automáticas, todas ainda sem rede: 4 respostas 503
    await expect.poll(() => respostas.length, { timeout: 20_000 }).toBe(4);
    // depois do teto, a página para de recarregar sozinha (sem laço sem fim)
    // espera no processo do teste (não dentro da página, que as recargas trocam)
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(respostas, "o teto de tentativas automáticas").toHaveLength(4);
    expect(respostas.every((status) => status === 503)).toBe(true);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITULO_OFFLINE);
    await ctx.close();
  });

  for (const tema of TEMAS) {
    test(`${tema}: dentro do app, perder a conexão mostra o aviso e ele some ao voltar`, async ({
      browser,
    }) => {
      const ctx = await abrirContexto(browser, LARGURAS[0], tema);
      const page = await ctx.newPage();
      await page.goto("/login", { waitUntil: "domcontentloaded" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", tema);
      const aviso = page.getByTestId("aviso-sem-conexao");
      await expect(aviso).toHaveAttribute("role", "status");
      await expect(aviso).toHaveText("");
      // só corta a rede depois que a página hidratou: sem rede no meio do carregamento,
      // o import de um pedaço da página falha, o roteador recarrega e o aviso some
      await expect(aviso).toHaveAttribute("data-pronto", "sim");

      await ctx.setOffline(true);
      await expect(aviso).toContainText("Você está sem conexão");
      await conferirAxe(page, `aviso sem conexão ${tema}`);

      await ctx.setOffline(false);
      await expect(aviso).toContainText("A conexão voltou");
      await expect(aviso).toHaveText("", { timeout: 15_000 });
      await ctx.close();
    });
  }
});
