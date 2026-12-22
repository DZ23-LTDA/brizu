import { test, expect, type Request } from "@playwright/test";

import { descreverDeslocamentos, piorJanela, type Deslocamento } from "../support/deslocamentos";

/**
 * CLS das páginas em que o A/B de desempenho mede (medir-desempenho): a página
 * abre como a de um visitante novo (sem consentimento respondido, sem fontes no
 * cache, com animação), um PerformanceObserver registra desde o começo
 * (buffered) cada layout-shift com os nós que se deslocaram (o seletor e os
 * retângulos antes e depois), e o teste espera a página assentar: o load, as
 * fontes, a mascote (que aparece aos 3 s) e 1,5 s sem deslocamento novo. Passou
 * de 0,01 (a soma da pior janela, como o Lighthouse), reprova com a lista de
 * quem se deslocou, para dizer o culpado e não só o número.
 *
 * Sem banco (contraste-e2e, passo do CSS no HTML): a home e os planos. No job
 * com banco, a loja semeada e o /agendar dela entram por E2E_ROTAS_CLS
 * (scripts/e2e/agendamento-banco-local.sh).
 */
const ROTAS_PEDIDAS = process.env["E2E_ROTAS_CLS"];
// um segmento vazio (",," ou vírgula no fim) é recusado, não filtrado: tiraria uma rota calado
const ROTAS = ROTAS_PEDIDAS === undefined ? ["/", "/planos"] : ROTAS_PEDIDAS.split(",");
// definida e vazia (slug que não veio) não pode virar verde sem medir nada
if (ROTAS_PEDIDAS === "") throw new Error("E2E_ROTAS_CLS veio sem rota nenhuma para medir");
// um slug vazio vira "/" ou "/agendar/": mediria outra página em vez da pedida
for (const rota of ROTAS) {
  // e barra invertida, espaço, ? ou # sairiam da baseURL ou da rota pedida
  // (e "." ou "..", que a URL normaliza para outro caminho, e o % que os disfarça)
  if (
    !/^\/([^/\\?#%\s]+(\/[^/\\?#%\s]+)*)?$/.test(rota) ||
    rota.split("/").some((parte) => parte === "." || parte === "..")
  )
    throw new Error(`E2E_ROTAS_CLS tem uma rota malformada (slug vazio?): "${rota}"`);
}
/** No job com banco, o <title> de cada página tem de trazer o nome da loja da execução. */
const TITULO_PEDIDO = process.env["E2E_TITULO_CLS"];
if (TITULO_PEDIDO === "") throw new Error("E2E_TITULO_CLS veio vazio");
if (ROTAS_PEDIDAS !== undefined && ROTAS.includes("/"))
  throw new Error("E2E_ROTAS_CLS repete a home, que já roda sem banco: o slug veio vazio?");
/** As telas do A/B: celular (a altura de um aparelho comum) e computador. */
const TELAS = [
  { largura: 390, altura: 844 },
  { largura: 1280, altura: 900 },
];
/** Acima disto reprova: o "bom" do Google é 0,1; aqui a meta é não deslocar. */
const LIMITE_DO_CLS = 0.01;
/** A mascote entra aos 3 s; a medida só fecha 6 s depois da navegação e 4 s depois do load. */
const ASSENTA_DEPOIS_DE_MS = 6_000;
const ASSENTA_DEPOIS_DO_LOAD_MS = 4_000;
/** Sem pedido de rede em voo e sem deslocamento novo por este tempo, a página assentou. */
const QUIETA_POR_MS = 1_500;
/** Teto da espera pela página quieta, depois do load. */
const ESPERA_MAXIMA_MS = 20_000;

// load, fontes, 6 s de espera e até 20 s até assentar: 30 s é pouco num runner ocupado
test.describe.configure({ timeout: 90_000 });

declare global {
  interface Window {
    __deslocamentos?: Deslocamento[];
    /** Só fica true depois de o observe() voltar sem erro. */
    __observadorAtivo?: boolean;
  }
}

/** Registra cada layout-shift, desde antes do primeiro script da página. */
function registrarDeslocamentos() {
  const lista: Deslocamento[] = [];
  window.__deslocamentos = lista;
  const seletor = (no: Node | null): string => {
    const partes: string[] = [];
    let atual: Element | null = no instanceof Element ? no : (no?.parentElement ?? null);
    while (atual && atual !== document.body && partes.length < 5) {
      let parte = atual.tagName.toLowerCase();
      if (atual.id) parte += `#${atual.id}`;
      const testid = atual.getAttribute("data-testid");
      if (testid) parte += `[data-testid="${testid}"]`;
      const classes = [...atual.classList].slice(0, 3);
      if (classes.length) parte += `.${classes.join(".")}`;
      partes.unshift(parte);
      atual = atual.parentElement;
    }
    return partes.join(" > ") || "(fora do body)";
  };
  const retangulo = (r: DOMRectReadOnly) => ({
    x: Math.round(r.x),
    y: Math.round(r.y),
    largura: Math.round(r.width),
    altura: Math.round(r.height),
  });
  type Entrada = PerformanceEntry & {
    value: number;
    hadRecentInput: boolean;
    sources?: { node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[];
  };
  new PerformanceObserver((registro) => {
    for (const e of registro.getEntries() as Entrada[]) {
      lista.push({
        valor: e.value,
        instante: e.startTime,
        entradaRecente: e.hadRecentInput,
        // o nó é lido agora: depois ele pode sair do documento
        fontes: (e.sources ?? []).map((f) => ({
          seletor: seletor(f.node),
          texto: (f.node?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 50),
          antes: retangulo(f.previousRect),
          depois: retangulo(f.currentRect),
        })),
      });
    }
  }).observe({ type: "layout-shift", buffered: true });
  window.__observadorAtivo = PerformanceObserver.supportedEntryTypes.includes("layout-shift");
}

for (const { largura, altura } of TELAS) {
  for (const rota of ROTAS) {
    test(`${rota} em ${largura}px: a página assenta sem deslocar o que já pintou`, async ({
      browser,
    }) => {
      // a baseURL do projeto vai explícita: o contexto é criado à mão, não pelo fixture
      // (e o idioma e o fuso, que mudam o texto da página); sem storageState: visitante novo
      const { baseURL, locale, timezoneId } = test.info().project.use;
      expect(baseURL, "o projeto do Playwright sem baseURL").toBeTruthy();
      const contexto = await browser.newContext({
        baseURL,
        locale,
        timezoneId,
        viewport: { width: largura, height: altura },
      });
      try {
        await contexto.addInitScript(registrarDeslocamentos);
        const page = await contexto.newPage();
        // os pedidos em voo contam do começo ao fim: o networkidle do Playwright só
        // dispara uma vez, e um pedido lento que sai depois dele passaria despercebido
        // (num redirecionamento, o pedido redirecionado termina com requestfinished)
        const emVoo = new Set<Request>();
        let mudouARede = Date.now();
        const entrou = (pedido: Request) => {
          emVoo.add(pedido);
          mudouARede = Date.now();
        };
        const saiu = (pedido: Request) => {
          emVoo.delete(pedido);
          mudouARede = Date.now();
        };
        page.on("request", entrou);
        page.on("requestfinished", saiu);
        page.on("requestfailed", saiu);
        const esperada = new URL(rota, baseURL);
        const conferirAPagina = async (quando: string) => {
          // nem um redirecionamento (no servidor ou no cliente, depois do load) para
          // outra página, de outra origem ou do mesmo app, que também responda 200
          const final = new URL(page.url());
          const caminho = decodeURIComponent(final.pathname);
          expect(final.origin, `${rota} saiu da origem (${quando})`).toBe(esperada.origin);
          expect(caminho === "/" ? caminho : caminho.replace(/\/+$/, ""), `${rota} ${quando}`).toBe(
            decodeURIComponent(esperada.pathname),
          );
          if (TITULO_PEDIDO !== undefined)
            expect(await page.title(), `${rota}: o título da página (${quando})`).toContain(
              TITULO_PEDIDO,
            );
        };
        const resposta = await page.goto(rota);
        // rota renomeada não pode virar verde medindo a página de erro
        expect(resposta?.status(), `${rota} respondeu`).toBe(200);
        await page.waitForLoadState("load");
        const load = await page.evaluate(() => performance.now());
        await page.evaluate(() => document.fonts.ready);
        await expect(page.locator("h1").first(), `${rota} pintou o título`).toBeVisible();
        await conferirAPagina("depois do load");
        // o observador entrou antes da página e está inscrito: lista vazia é medida, não ausência
        expect(
          await page.evaluate(() => window.__observadorAtivo === true),
          "o PerformanceObserver de layout-shift não está ativo",
        ).toBe(true);
        const depoisDe = Math.max(ASSENTA_DEPOIS_DE_MS, load + ASSENTA_DEPOIS_DO_LOAD_MS);
        // assenta quando, ao mesmo tempo: passou a hora mínima (a mascote), não há
        // pedido em voo nem deslocamento há QUIETA_POR_MS (o "quieto" conta do fim
        // do último pedido: conteúdo tardio chega pela rede). O teto
        // conta de quando a página PODE assentar: um load lento não reprova sem tempo
        const falta = Math.max(0, depoisDe - (await page.evaluate(() => performance.now())));
        const prazo = Date.now() + falta + ESPERA_MAXIMA_MS;
        let assentou = false;
        while (Date.now() < prazo) {
          const { agora, ultimo } = await page.evaluate(() => {
            const lista = window.__deslocamentos ?? [];
            return {
              agora: performance.now(),
              ultimo: lista.length ? lista[lista.length - 1]!.instante : 0,
            };
          });
          const redeQuieta = emVoo.size === 0 && Date.now() - mudouARede >= QUIETA_POR_MS;
          if (agora >= depoisDe && redeQuieta && agora - ultimo >= QUIETA_POR_MS) {
            assentou = true;
            break;
          }
          await page.waitForTimeout(250);
        }
        await conferirAPagina("ao fim da medida");
        const deslocamentos = await page.evaluate(() => window.__deslocamentos ?? []);
        const { cls, deslocamentos: culpados } = piorJanela(deslocamentos);
        const lista = descreverDeslocamentos(culpados);
        expect(
          assentou,
          `a página não assentou (rede ociosa e sem deslocamento) em ${ESPERA_MAXIMA_MS} ms depois de poder assentar; pedidos em voo: ${[...emVoo].map((p) => `${p.resourceType()} ${p.url()}`).join(", ") || "nenhum"}:\n${lista}`,
        ).toBe(true);
        expect(
          cls,
          `CLS ${cls.toFixed(4)} em ${rota} a ${largura}px (limite ${LIMITE_DO_CLS}); deslocaram-se:\n${lista}`,
        ).toBeLessThanOrEqual(LIMITE_DO_CLS);
      } finally {
        await contexto.close();
      }
    });
  }
}
