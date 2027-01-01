import { expect, test, type Page } from "@playwright/test";

import {
  buscarComNovaTentativa,
  entregaDescartada,
  entregarTolerante,
  registrarEEntregar,
} from "./support/entrega-tolerante";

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
 * O GTM só liga em brizu.com.br (src/lib/conta/consentimento.ts, gtmHabilitado): o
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
  /** problemas do próprio teste ao repassar pedidos ao app (devem ficar vazios) */
  falhas: string[];
  /** quedas do socket recuperadas com nova tentativa (ficam no relatório do teste) */
  repetidos: string[];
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
  const r: Registro = { gtm: [], coleta: [], barrado: [], falhas: [], repetidos: [], navegou: [] };
  await pagina.context().route("**/*", async (rota) => {
    const pedido = rota.request();
    const host = new URL(pedido.url()).hostname;
    const referer = pedido.headers()["referer"] ?? "";
    // registrado ANTES da entrega: um pedido que chega enquanto a página
    // navega continua contado, mesmo que a entrega seja descartada
    if (host === "www.googletagmanager.com") {
      await registrarEEntregar(r.gtm, { url: pedido.url(), referer }, () =>
        rota.fulfill({ status: 200, contentType: "application/javascript", body: GTM_FALSO }),
      );
      return;
    }
    if (/(^|\.)(google-analytics|doubleclick|google)\.(com|net)$/.test(host)) {
      await registrarEEntregar(
        r.coleta,
        { url: pedido.url(), referer, corpo: pedido.postData() ?? "" },
        () => rota.fulfill({ status: 204, body: "" }),
      );
      return;
    }
    // nada além do app em teste sai daqui (mas fica registrado e é varrido);
    // https://brizu.com.br sem porta é o site real, não o app em teste
    if (new URL(pedido.url()).origin !== new URL(base()).origin) {
      r.barrado.push({ url: pedido.url(), referer, corpo: pedido.postData() ?? "" });
      return rota.abort();
    }
    // Todo pedido ao app passa por aqui e é buscado pelo Node no endereço local
    // configurado, com o Host que o navegador mandaria. Motivos: (1) o app em
    // teste roda em http e, sem Supabase em http, o CSP leva
    // upgrade-insecure-requests; fora de localhost (brizu.com.br mapeado) o
    // navegador pediria os scripts em https e a página não hidrataria (CI); (2)
    // com só o HTML vindo daqui, a regra de rede privada do Chromium barraria o
    // resto vindo de 127.0.0.1. Do CSP só sai essa diretiva; o resto (inclusive
    // script-src e connect-src do GTM) continua valendo. Redirecionamentos são
    // seguidos aqui (o pedido seguinte de um redirecionamento não volta a esta
    // interceptação, e o CSP dele chegaria intacto).
    const origem = new URL(base()).origin;
    let atual = new URL(pedido.url());
    let resposta;
    try {
      // redirecionamento seguido à mão, salto a salto, e só dentro do app em
      // teste: destino fora dele é barrado e registrado, nunca buscado
      for (let salto = 0; ; salto++) {
        const url = new URL(atual.pathname + atual.search, alvo().origin).toString();
        const hostDoApp = atual.host;
        // queda do socket sob carga: nova tentativa limitada, só em GET/HEAD
        resposta = await buscarComNovaTentativa(
          () =>
            rota.fetch({ url, headers: { ...pedido.headers(), host: hostDoApp }, maxRedirects: 0 }),
          {
            podeRepetir: ["GET", "HEAD"].includes(pedido.method()),
            aoRepetir: (erro, tentativa) => {
              const queda = `${atual.pathname} (tentativa ${tentativa}): ${String(erro).split("\n")[0]}`;
              r.repetidos.push(queda);
              test
                .info()
                .annotations.push({ type: "queda do socket repetida", description: queda });
            },
          },
        );
        const destino = resposta.headers().location;
        if (resposta.status() < 300 || resposta.status() > 399 || !destino) break;
        const proximo = new URL(destino, atual);
        if (proximo.origin !== origem) {
          r.barrado.push({ url: proximo.toString(), referer: atual.toString(), corpo: "" });
          return rota.abort();
        }
        // os cenários só navegam com GET anônimo: redirecionamento de outro
        // método, com cookie no meio do caminho ou em laço não é reproduzido
        // aqui (a semântica do navegador seria outra); vira falha do teste
        if (pedido.method() !== "GET" || resposta.headers()["set-cookie"] || salto >= 5) {
          r.falhas.push(`redirecionamento não suportado: ${pedido.method()} ${atual.pathname}`);
          return rota.abort();
        }
        atual = proximo;
      }
    } catch (e) {
      // a página navegou com o pedido no ar: não há mais para quem buscar
      if (entregaDescartada(e)) return;
      r.falhas.push(`falha ao buscar ${atual.pathname}: ${String(e)}`);
      await entregarTolerante(() => rota.abort());
      return;
    }
    const cabecalhos = resposta.headers();
    const csp = cabecalhos["content-security-policy"];
    if (csp) {
      cabecalhos["content-security-policy"] = csp
        .split(";")
        .map((d) => d.trim())
        .filter((d) => d && d.toLowerCase().split(/\s+/)[0] !== "upgrade-insecure-requests")
        .join("; ");
    }
    await entregarTolerante(() => rota.fulfill({ response: resposta, headers: cabecalhos }));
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
  expect(r.falhas, "o teste repassou todos os pedidos ao app").toEqual([]);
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
    await page.getByPlaceholder("Corte, unhas, massagem…").fill(MARCA);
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
    await page.getByPlaceholder("Corte, unhas, massagem…").fill(MARCA);
    await page.getByRole("button", { name: "Buscar", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(MARCA));
    await page.goto(`${base()}/sou-cliente?q=${MARCA}&servico=${MARCA}s`);
    await page.goto(base() + "/planos");
    await page.waitForTimeout(1500);
    expect(r.gtm, "GTM baixado mesmo com a recusa").toEqual([]);
    expect(r.coleta, "envio ao Google mesmo com a recusa").toEqual([]);
    expect(r.falhas, "o teste repassou todos os pedidos ao app").toEqual([]);
    expect(JSON.stringify(r.barrado).includes(MARCA), "marcador em pedido a outro host").toBe(
      false,
    );
  });
});
