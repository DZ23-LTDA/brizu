import { expect, test, type Page } from "@playwright/test";

/*
 * TEC-10: o texto livre da busca (q, servico, cidade) nunca chega à medição.
 *
 * Nada sai do PC: o gtm.js e o coletor do Google são interceptados. O gtm.js
 * falso imita o GA4 com medição avançada: page_view no carregamento e a cada
 * mudança de histórico, com dl = location.href e dr = referenciador, e repassa
 * ao "coletor" tudo o que for empurrado no dataLayer. Um marcador sintético
 * único é digitado na busca; ele não pode aparecer em nenhuma URL, referenciador
 * ou corpo enviado. Na recusa, nada do Google é baixado nem enviado.
 *
 * O GTM só liga em brizu.com.br (src/lib/consentimento.ts, gtmHabilitado): o
 * navegador resolve brizu.com.br para 127.0.0.1, na porta do app em teste.
 */
// Service worker bloqueado: o route() do Playwright não vê pedidos feitos por
// ele, e o PWA registra um; assim todo pedido passa pela interceptação.
test.use({
  serviceWorkers: "block",
  launchOptions: { args: ["--host-resolver-rules=MAP brizu.com.br 127.0.0.1"] },
});

const GTM_FALSO = `
(function(){
  var ultimo = document.referrer;
  function envia(dados){
    fetch('https://www.google-analytics.com/g/collect?' + new URLSearchParams(dados), {method:'POST', mode:'no-cors', keepalive:true});
  }
  function pv(){ envia({en:'page_view', dl: location.href, dr: ultimo, dt: document.title}); ultimo = location.href; }
  pv();
  ['pushState','replaceState'].forEach(function(m){
    var o = history[m];
    history[m] = function(){ var r = o.apply(this, arguments); setTimeout(pv, 0); return r; };
  });
  addEventListener('popstate', function(){ setTimeout(pv, 0); });
  var dl = window.dataLayer = window.dataLayer || [];
  var push = dl.push.bind(dl);
  dl.push = function(){
    for (var i = 0; i < arguments.length; i++) {
      try { envia({en:'datalayer', ep: JSON.stringify(arguments[i]), dl: location.href}); } catch(e){}
    }
    return push.apply(null, arguments);
  };
})();`;

type Registro = {
  gtm: { url: string; referer: string }[];
  coleta: { url: string; referer: string; corpo: string }[];
  /** pedidos a outros hosts, barrados aqui (também varridos pelo marcador) */
  barrado: { url: string; referer: string; corpo: string }[];
  navegou: string[];
};

const MARCA = `zqtec10${Date.now().toString(36)}`;

const LOCAL = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** O app em teste: o mesmo protocolo e porta, com o host brizu.com.br mapeado para 127.0.0.1. */
function alvo(): URL {
  const configurado = test.info().project.use.baseURL ?? process.env.E2E_BASE_URL;
  if (!configurado) throw new Error("sem baseURL nem E2E_BASE_URL: não sei onde está o app");
  return new URL(configurado);
}

function base(): string {
  const url = alvo();
  return `${url.protocol}//brizu.com.br${url.port ? `:${url.port}` : ""}`;
}

// O mapeamento só vale para um app nesta máquina: alvo remoto (staging, https
// de outro host) não é reescrito para outro lugar; a suíte não roda.
test.beforeEach(() => {
  test.skip(!LOCAL.has(alvo().hostname), "medição só é testada contra o app local");
});

async function interceptar(pagina: Page): Promise<Registro> {
  const r: Registro = { gtm: [], coleta: [], barrado: [], navegou: [] };
  await pagina.context().route("**/*", (rota) => {
    const pedido = rota.request();
    const host = new URL(pedido.url()).hostname;
    const referer = pedido.headers()["referer"] ?? "";
    if (host === "www.googletagmanager.com") {
      r.gtm.push({ url: pedido.url(), referer });
      return rota.fulfill({ status: 200, contentType: "application/javascript", body: GTM_FALSO });
    }
    if (/(^|\.)(google-analytics|doubleclick|google)\.(com|net)$/.test(host)) {
      r.coleta.push({ url: pedido.url(), referer, corpo: pedido.postData() ?? "" });
      return rota.fulfill({ status: 204, body: "" });
    }
    // nada além do app em teste sai daqui (mas fica registrado e é varrido)
    if (host !== "brizu.com.br") {
      r.barrado.push({ url: pedido.url(), referer, corpo: pedido.postData() ?? "" });
      return rota.abort();
    }
    return rota.continue();
  });
  pagina.on("framenavigated", (f) => {
    if (f === pagina.mainFrame()) r.navegou.push(f.url());
  });
  return r;
}

async function escolher(pagina: Page, botao: "Aceitar" | "Só os essenciais") {
  await pagina.getByRole("button", { name: botao, exact: true }).click();
}

/** Caminhos das páginas que receberam page_view no coletor. */
function paginasMedidas(r: Registro): string[] {
  return r.coleta
    .map((c) => new URL(c.url).searchParams)
    .filter((p) => p.get("en") === "page_view" && p.get("dl"))
    .map((p) => new URL(p.get("dl") as string).pathname);
}

/**
 * Com aceite: o GTM rodou e mediu a página de destino, a busca chegou ao
 * endereço, e o marcador ficou de fora de tudo o que foi enviado.
 */
async function conferirAceite(r: Registro, destino: string) {
  // sem falso verde: a página final foi medida e a busca aconteceu de verdade
  await expect
    .poll(() => paginasMedidas(r), { message: `page_view de ${destino}` })
    .toContain(destino);
  expect(r.gtm.length, "o GTM foi carregado depois do aceite").toBeGreaterThan(0);
  expect(
    r.navegou.some((u) => u.includes(MARCA)),
    "a busca com o marcador chegou ao endereço",
  ).toBe(true);
  for (const item of [...r.gtm, ...r.coleta, ...r.barrado]) {
    const texto = JSON.stringify(item);
    expect(
      texto.includes(MARCA),
      `marcador na medição: ${texto.replaceAll(MARCA, "<MARCA>")}`,
    ).toBe(false);
  }
}

test.describe("medição pública sem o texto da busca (TEC-10)", () => {
  test("aceite e depois abertura direta da busca com q e servico", async ({ page }) => {
    const r = await interceptar(page);
    await page.goto(base() + "/");
    await escolher(page, "Aceitar");
    await page.goto(`${base()}/sou-cliente?q=${MARCA}&servico=${MARCA}s`);
    await page.goto(base() + "/planos");
    await conferirAceite(r, "/planos");
  });

  test("abertura direta da busca em sessão nova, aceite numa página medida depois", async ({
    page,
  }) => {
    const r = await interceptar(page);
    await page.goto(`${base()}/sou-cliente?q=${MARCA}&servico=${MARCA}s`);
    // página com texto livre não é medida: nem mostra o aviso (depois de a
    // página assentar, para a ausência não ser só pressa)
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1000);
    await expect(page.getByRole("button", { name: "Aceitar", exact: true })).toHaveCount(0);
    await page.goto(base() + "/");
    await escolher(page, "Aceitar");
    await page.goto(base() + "/planos");
    await conferirAceite(r, "/planos");
  });

  test("aceite na home, envio do formulário de busca e navegação interna", async ({ page }) => {
    const r = await interceptar(page);
    await page.goto(base() + "/");
    await escolher(page, "Aceitar");
    await expect.poll(() => r.gtm.length).toBeGreaterThan(0);
    await page.getByPlaceholder("Corte, unhas, pilates…").fill(MARCA);
    await page.getByPlaceholder("Cidade").fill(`${MARCA}c`);
    await page.getByRole("button", { name: "Buscar", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(MARCA));
    // volta pelo histórico e segue para outra página medida
    await page.goBack();
    await expect(page).toHaveURL(base() + "/");
    await page.goto(base() + "/planos");
    await conferirAceite(r, "/planos");
  });

  test("aceite, busca e saída por carregamento completo: referenciador sem a busca", async ({
    page,
  }) => {
    const r = await interceptar(page);
    await page.goto(base() + "/");
    await escolher(page, "Aceitar");
    await page.goto(`${base()}/sou-cliente?q=${MARCA}&servico=${MARCA}s`);
    // a busca ficou no endereço (sem redirecionar para fora dela)
    expect(page.url()).toContain(`/sou-cliente?q=${MARCA}`);
    // link comum, aba nova ou location.assign: a página medida abre com o
    // referenciador da busca (mesma origem) e o GA4 o lê no primeiro page_view
    await page.evaluate(() => window.location.assign("/planos"));
    await expect(page).toHaveURL(base() + "/planos");
    const referenciador = await page.evaluate(() => document.referrer);
    expect(new URL(referenciador).pathname, "referenciador só com a origem").toBe("/");
    await conferirAceite(r, "/planos");
  });

  test("recusa: nada do Google é baixado nem enviado", async ({ page }) => {
    const r = await interceptar(page);
    await page.goto(base() + "/");
    await escolher(page, "Só os essenciais");
    await page.getByPlaceholder("Corte, unhas, pilates…").fill(MARCA);
    await page.getByRole("button", { name: "Buscar", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(MARCA));
    await page.goto(`${base()}/sou-cliente?q=${MARCA}&servico=${MARCA}s`);
    await page.goto(base() + "/planos");
    await page.waitForTimeout(1500);
    expect(r.gtm, "GTM baixado mesmo com a recusa").toEqual([]);
    expect(r.coleta, "envio ao Google mesmo com a recusa").toEqual([]);
    expect(JSON.stringify(r.barrado).includes(MARCA), "marcador em pedido a outro host").toBe(
      false,
    );
  });
});
