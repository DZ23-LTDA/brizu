/**
 * Rotas cujo código saiu do pacote de entrada (fatia 2 do G0 do CPU da hidratação
 * do /agendar): a página do /horario (antes exportada pela própria rota) e o artigo
 * do blog (que levava o cabeçalho e o rodapé públicos para a entrada). Aqui se
 * confere que as duas continuam abrindo por link direto, por navegação dentro do app
 * (com o mesmo título, canonical, robots e JSON-LD que o servidor manda), quando o
 * código delas falha uma vez (deploy novo, rede ruim) e, o horário, sem rede, pelo
 * service worker do PWA.
 *
 * Não precisa de banco: sem o token, o horário diz que o link não vale; sem banco o
 * artigo cai na própria tela de erro, com banco na de "não encontrado".
 */
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

type Rota = { caminho: string; titulo: RegExp };

const ROTAS: Rota[] = [
  { caminho: "/horario", titulo: /Este link não vale mais/ },
  {
    caminho: "/blog/artigo-que-nao-existe-e2e",
    titulo: /Artigo não encontrado|Erro ao carregar artigo/,
  },
];

const ERRO_DE_IMPORTACAO =
  /dynamically imported module|Importing a module script failed|ChunkLoadError/i;

function vigiarErrosDeImportacao(page: Page) {
  const erros: string[] = [];
  page.on("pageerror", (e) => {
    if (ERRO_DE_IMPORTACAO.test(e.message)) erros.push(e.message);
  });
  page.on("console", (m) => {
    if (m.type() === "error" && ERRO_DE_IMPORTACAO.test(m.text())) erros.push(m.text());
  });
  return erros;
}

async function conferirTitulo(page: Page, rota: Rota) {
  const titulo = page.locator("h1").first();
  await expect(titulo, `${rota.caminho}: título da tela`).toBeVisible({ timeout: 30_000 });
  await expect(titulo).toHaveText(rota.titulo);
}

const comoRegex = (caminho: string) => new RegExp(`${caminho.replace(/[/$]/g, "\\$&")}$`);

/** Navegação dentro do app, sem recarregar: o roteador ouve o popstate. */
async function navegarSemRecarregar(page: Page, caminho: string) {
  await page.evaluate((destino) => {
    (window as unknown as Record<string, unknown>).__semRecarregar = true;
    history.pushState({}, "", destino);
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  }, caminho);
  await expect(page).toHaveURL(comoRegex(caminho));
}

/**
 * O roteador só ouve a navegação depois de hidratar. Se ainda não hidratou, a
 * tela de destino nunca aparece e o teste falha (não passa por engano).
 */
async function esperarHidratacao(page: Page) {
  await page.waitForLoadState("networkidle");
}

type Metadados = { titulo: string; canonical: string; robots: string[]; jsonLd: string[] };

const desfazerEntidades = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** Título, canonical, robots e JSON-LD (normalizado) do HTML que o servidor manda. */
function metadadosDoHtml(html: string): Metadados {
  const head = html.match(/<head>([\s\S]*?)<\/head>/)?.[1] ?? "";
  const atributo = (tag: string, nome: string) =>
    tag.match(new RegExp(`${nome}="([^"]*)"`))?.[1] ?? "";
  const canonical = [...head.matchAll(/<link[^>]*>/g)]
    .map((m) => m[0])
    .find((t) => /rel="canonical"/.test(t));
  return {
    titulo: desfazerEntidades(head.match(/<title>([^<]*)<\/title>/)?.[1] ?? ""),
    canonical: canonical ? desfazerEntidades(atributo(canonical, "href")) : "",
    robots: [...head.matchAll(/<meta[^>]*>/g)]
      .map((m) => m[0])
      .filter((t) => /name="robots"/.test(t))
      .map((t) => atributo(t, "content")),
    jsonLd: [...head.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)]
      .map((m) => JSON.stringify(JSON.parse(m[1])))
      .sort(),
  };
}

/** Os mesmos metadados, lidos do documento depois da navegação dentro do app. */
function metadadosDaPagina(page: Page): Promise<Metadados> {
  return page.evaluate(() => ({
    titulo: document.title,
    canonical:
      document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.getAttribute("href") ??
      "",
    robots: [...document.head.querySelectorAll<HTMLMetaElement>('meta[name="robots"]')].map(
      (m) => m.content,
    ),
    jsonLd: [...document.head.querySelectorAll('script[type="application/ld+json"]')]
      .map((s) => JSON.stringify(JSON.parse(s.textContent ?? "null")))
      .sort(),
  }));
}

test.describe("rotas com código fora do pacote de entrada", () => {
  test.describe.configure({ timeout: 120_000 });

  for (const rota of ROTAS) {
    test(`${rota.caminho}: abre por link direto`, async ({ page }) => {
      const erros = vigiarErrosDeImportacao(page);
      const resposta = await page.goto(rota.caminho);
      expect(resposta, `${rota.caminho} respondeu`).not.toBeNull();
      await conferirTitulo(page, rota);
      expect(erros, "erro ao importar código sob demanda").toEqual([]);
    });

    test(`${rota.caminho}: abre por navegação dentro do app, com o head do servidor`, async ({
      page,
    }) => {
      const erros = vigiarErrosDeImportacao(page);
      await page.goto("/termos");
      await esperarHidratacao(page);
      await navegarSemRecarregar(page, rota.caminho);
      await conferirTitulo(page, rota);
      const semRecarregar = await page.evaluate(
        () => (window as unknown as Record<string, unknown>).__semRecarregar === true,
      );
      expect(semRecarregar, "a página não recarregou").toBe(true);
      // título, canonical, robots e JSON-LD da rota iguais aos do HTML do servidor
      const doServidor = metadadosDoHtml(await (await page.request.get(rota.caminho)).text());
      expect(doServidor.titulo, `${rota.caminho}: título no HTML do servidor`).toBeTruthy();
      await expect(page).toHaveTitle(doServidor.titulo);
      await expect
        .poll(
          async () => {
            const naPagina = await metadadosDaPagina(page);
            // o robots da página anterior fica no documento na navegação dentro do app
            // (já era assim antes desta fatia, conferido na base 564a82f0): aqui se
            // exige que o robots que o servidor manda esteja lá, normalizado sem espaço
            const semEspaco = (l: string[]) => l.map((r) => r.replace(/\s+/g, ""));
            const robotsPresente = semEspaco(doServidor.robots).every((r) =>
              semEspaco(naPagina.robots).includes(r),
            );
            return { ...naPagina, robots: robotsPresente ? doServidor.robots : naPagina.robots };
          },
          { timeout: 15_000 },
        )
        .toEqual(doServidor);
      expect(erros, "erro ao importar código sob demanda").toEqual([]);
    });

    test(`${rota.caminho}: código que falha uma vez se recupera`, async ({ page }) => {
      await page.goto("/termos");
      await esperarHidratacao(page);
      const origemAntes = await page.evaluate(() => performance.timeOrigin);
      // a primeira tentativa de baixar código novo falha (deploy novo, rede ruim); o
      // recarregamento pede o documento de novo e, a partir dele, a rede volta (o
      // pushState não pede documento, então a falha vale para a navegação no app)
      let recarregou = false;
      let falhou = false;
      page.on("request", (r) => {
        if (r.isNavigationRequest() && r.frame() === page.mainFrame()) recarregou = true;
      });
      await page.route("**/assets/*.js", (r) => {
        if (recarregou) return r.continue();
        falhou = true;
        return r.abort();
      });
      await navegarSemRecarregar(page, rota.caminho);
      // o roteador se recupera recarregando a página: outra origem de tempo
      await expect
        .poll(() => page.evaluate(() => performance.timeOrigin).catch(() => origemAntes), {
          timeout: 30_000,
        })
        .not.toBe(origemAntes);
      expect(falhou, "o teste provocou a falha do código").toBe(true);
      await conferirTitulo(page, rota);
      await expect(page).toHaveURL(comoRegex(rota.caminho));
    });
  }

  /**
   * Registra o service worker de produção, espera o precache, corta a rede e passa a
   * contar os pedidos de /assets/ que falharem. O app não registra o service worker
   * em localhost (e desregistra o que achar, src/lib/infra/pwa-register.ts): o registro é do
   * teste, como no pwa-offline.spec.
   */
  async function semRedeComServiceWorker(page: Page, context: BrowserContext) {
    await page.addInitScript(() => {
      navigator.serviceWorker.getRegistrations = async () => [];
    });
    await page.goto("/termos", { waitUntil: "domcontentloaded" });
    await page.evaluate(async () => {
      await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
    });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, {
      timeout: 30_000,
    });
    // espera o precache ter o pedaço da página do horário (achado pelo texto dela,
    // não pelo nome do arquivo); sem ele no prazo, o teste falha em vez de seguir
    const pedacoDoHorario = await page.evaluate(async () => {
      const prazo = Date.now() + 60_000;
      while (Date.now() < prazo) {
        for (const nome of await caches.keys()) {
          const cache = await caches.open(nome);
          for (const pedido of await cache.keys()) {
            if (!/\/assets\/[^/]+\.js/.test(pedido.url)) continue;
            const resposta = await cache.match(pedido);
            if ((await resposta?.text())?.includes("Abrindo seu horário")) {
              return new URL(pedido.url).pathname;
            }
          }
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      return null;
    });
    expect(pedacoDoHorario, "pedaço da página do horário no precache").toBeTruthy();
    await esperarHidratacao(page);
    const assetsQueFalharam: string[] = [];
    page.on("requestfailed", (r) => {
      if (r.url().includes("/assets/")) assetsQueFalharam.push(r.url());
    });
    await context.setOffline(true);
    return { assetsQueFalharam, pedacoDoHorario: pedacoDoHorario! };
  }

  // Sem rede, a página do /horario não depende do loader: abre a própria tela com o
  // código do aparelho. (O artigo tem loader que lê dados e fica esperando a leitura
  // sem rede, na base 564a82f0 e aqui.)
  test("sem rede: o horário abre a própria tela pelo código do aparelho", async ({
    page,
    context,
  }) => {
    const erros = vigiarErrosDeImportacao(page);
    const { assetsQueFalharam, pedacoDoHorario } = await semRedeComServiceWorker(page, context);
    const respostaDoPedaco = page.waitForResponse((r) => r.url().endsWith(pedacoDoHorario), {
      timeout: 30_000,
    });
    await navegarSemRecarregar(page, "/horario");
    const resposta = await respostaDoPedaco;
    expect(resposta.ok(), "pedaço da página do horário carregado").toBe(true);
    expect(resposta.fromServiceWorker(), "pedaço veio do service worker").toBe(true);
    await conferirTitulo(page, { caminho: "/horario", titulo: /Este link não vale mais/ });
    await context.setOffline(false);
    expect(assetsQueFalharam, "código que não veio do service worker").toEqual([]);
    expect(erros, "erro ao importar código sem rede").toEqual([]);
  });
});
