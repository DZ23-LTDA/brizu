import { test, expect, type BrowserContext, type Page } from "@playwright/test";

/**
 * /agendar com as fontes da marca fora do caminho até a hidratação
 * (src/lib/fontes-adiadas.ts). Roda no job com banco (a loja vem de
 * E2E_LOJA_FONTES, semeada por scripts/e2e/agendamento-banco-local.sh):
 * - primeira visita: sem preload das fontes, <html data-fontes="adiadas">
 *   desde a primeira pintura, e a Inter e a Sora só são pedidas depois que o
 *   React hidratou o serviço (o botão já tem o clique do app); depois, a marca
 *   sai e o aparelho lembra;
 * - segunda visita: as fontes entram direto (sem a marca);
 * - economia de dados: a marca fica e as fontes nunca são pedidas;
 * - página pública de marca: o preload continua (no /planos, também no celular);
 * - no /agendar a troca é de uma vez ("adiadas" → sem marca, trocaEmPartes); na
 *   home e nas funcionalidades, no celular, em partes ("adiadas" →
 *   "adiadas-inter" → sem marca: a Sora, depois a Inter por blocos), e o log
 *   guarda as tarefas longas em volta de cada troca (só registro, para saber se
 *   o TBT vem dela antes de gastar uma rodada de A/B).
 * Que a troca não mexe no layout, o fontes-reserva.spec confere (com o
 * /agendar em E2E_ROTAS_FONTES).
 */
const LOJA = process.env["E2E_LOJA_FONTES"];
const ROTA = `/agendar/${LOJA}`;

test.describe.configure({ timeout: 90_000 });
test.skip(!LOJA, "E2E_LOJA_FONTES não definida (precisa de uma loja semeada no banco)");

async function novoContexto(browser: import("@playwright/test").Browser, economia = false) {
  const contexto = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await contexto.addInitScript((economia) => {
    try {
      localStorage.setItem("brizu-consentimento-v1", JSON.stringify({ analise: false, versao: 1 }));
    } catch {
      // about:blank não tem localStorage; a página de verdade tem
    }
    if (economia)
      Object.defineProperty(navigator, "connection", {
        value: { saveData: true },
        configurable: true,
      });
    // estado da marca logo depois do <head> (o script inline já rodou)
    const w = window as unknown as Record<string, unknown>;
    // cada valor que a marca teve, com o instante: a troca em partes deixa rastro
    const historico: Array<{ valor: string | null; t: number }> = [];
    w["__historicoFontes"] = historico;
    // observa o document (subtree), não o <html>: este script pode rodar antes
    // de o parser criar o <html>, e só a marca dele interessa
    // e cada bloco que a Inter ocupou (data-fonte-pronta) e de onde o atributo
    // saiu depois, com o instante
    const blocos: Array<{ t: number; marcou: boolean; naTela: boolean }> = [];
    w["__blocosDaInter"] = blocos;
    new MutationObserver((mudancas) => {
      for (const m of mudancas)
        if (m.attributeName === "data-fonte-pronta")
          blocos.push({
            t: performance.now(),
            marcou: (m.target as Element).hasAttribute("data-fonte-pronta"),
            // na primeira tela no instante da marcação (a ordem da troca)
            // (medido só na marcação: na limpeza, nenhum layout a mais dentro da janela medida)
            naTela:
              (m.target as Element).hasAttribute("data-fonte-pronta") &&
              (() => {
                const r = (m.target as Element).getBoundingClientRect();
                return r.bottom > 0 && r.top < window.innerHeight;
              })(),
          });
        else if (m.target === document.documentElement)
          historico.push({
            valor: document.documentElement.getAttribute("data-fontes"),
            t: performance.now(),
          });
    }).observe(document, {
      attributes: true,
      subtree: true,
      attributeFilter: ["data-fontes", "data-fonte-pronta"],
    });
    // tarefas longas e quadros longos (com o tempo de estilo e layout), só registro
    const tarefas: Array<{
      tipo: string;
      inicio: number;
      duracao: number;
      estiloELayout?: number;
    }> = [];
    w["__tarefasLongas"] = tarefas;
    for (const tipo of ["longtask", "long-animation-frame"])
      try {
        new PerformanceObserver((lista) => {
          for (const e of lista.getEntries()) {
            const inicioDoLayout = (e as PerformanceEntry & { styleAndLayoutStart?: number })
              .styleAndLayoutStart;
            tarefas.push({
              tipo,
              inicio: Math.round(e.startTime),
              duracao: Math.round(e.duration),
              ...(inicioDoLayout
                ? { estiloELayout: Math.round(e.startTime + e.duration - inicioDoLayout) }
                : {}),
            });
          }
        }).observe({ type: tipo, buffered: true });
      } catch {
        // navegador sem esse tipo de entrada: o registro sai sem ele
      }
    document.addEventListener("DOMContentLoaded", () => {
      w["__fontesNoInicio"] = document.documentElement.getAttribute("data-fontes");
    });
    // o primeiro serviço já está hidratado: o botão existe e o React já ligou o
    // clique dele (a marca é do próprio app, não um relógio). Logo depois de
    // hidratar ele ainda pode estar desabilitado (o rascunho sendo aplicado):
    // para abrir a tela, o teste espera também que fique clicável.
    const servicoHidratado = (exigeClicavel = false) => {
      const b = document.querySelector<HTMLButtonElement>("main h1 + div button");
      if (!b || (exigeClicavel && b.disabled)) return false;
      const campos = b as unknown as Record<string, { onClick?: unknown } | undefined>;
      return Object.keys(b).some(
        (k) => k.startsWith("__reactProps$") && typeof campos[k]?.onClick === "function",
      );
    };
    w["__servicoHidratado"] = servicoHidratado;
    // quando o carregador pede as fontes (document.fonts.load), e se o serviço já
    // estava hidratado nesse instante: o pedido de rede de cada fonte tem de sair
    // depois disso, nunca da primeira pintura pelo CSS
    const prototipo = Object.getPrototypeOf(document.fonts) as FontFaceSet;
    const carregar = prototipo.load;
    prototipo.load = function (this: FontFaceSet, ...args: Parameters<FontFaceSet["load"]>) {
      if (w["__pedidoEm"] === undefined) {
        w["__pedidoEm"] = performance.now();
        w["__hidratadoNoPedido"] = servicoHidratado();
      }
      return carregar.apply(this, args);
    };
  }, economia);
  return contexto;
}

async function abrir(contexto: BrowserContext) {
  const page = await contexto.newPage();
  const resposta = await page.goto(ROTA);
  expect(resposta?.status(), `${ROTA} respondeu`).toBe(200);
  await page.waitForFunction(() =>
    (
      (window as unknown as Record<string, unknown>)["__servicoHidratado"] as (
        c: boolean,
      ) => boolean
    )(true),
  );
  return page;
}

/** O chunk da troca em partes (src/lib/troca-em-partes.ts) foi baixado nesta página? */
function baixouATroca(page: Page) {
  return page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .some((e) => /\/troca-em-partes-[^/]*\.js$/.test(new URL(e.name).pathname)),
  );
}

/**
 * Quantos scripts das fontes há no <head>. Pelo DOM, não por locator com hasText:
 * o Playwright não casa texto dentro de <script> nem de nada no <head>
 * (shouldSkipForTextMatching), e esse locator contaria sempre 0.
 */
function scriptsDasFontes(page: Page) {
  return page.evaluate(
    () =>
      [...document.head.querySelectorAll("script")].filter((s) =>
        (s.textContent ?? "").includes('"data-fontes"'),
      ).length,
  );
}

/** Quando cada fonte da marca foi pedida (ms desde a navegação). */
function pedidosDeFonte(page: Page) {
  return page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter((e) => /\/fonts\/(inter|sora)-latin\.woff2/.test(e.name))
      .map((e) => Math.round(e.startTime)),
  );
}

/**
 * Os valores que a marca teve, em ordem (o primeiro é o do script do <head>).
 * O instante de cada um é o da entrega ao observador: duas trocas na mesma
 * tarefa chegam juntas, com o mesmo instante; por isso a troca em partes exige
 * que a Inter entre num instante depois do da Sora.
 */
async function historicoDaMarca(page: Page) {
  const historico = await page.evaluate(
    () =>
      (window as unknown as Record<string, unknown>)["__historicoFontes"] as Array<{
        valor: string | null;
        t: number;
      }>,
  );
  const sora = historico.find((h) => h.valor === "adiadas-inter");
  const inter = historico.find((h) => h.valor === null);
  if (sora && inter)
    expect(inter.t, "a Inter trocou na mesma tarefa da Sora").toBeGreaterThan(sora.t);
  return historico.map((h) => h.valor);
}

/**
 * Registro no log (não reprova): as trocas da marca, quantos blocos a Inter
 * ocupou antes de a marca sair, e as tarefas longas da janela da troca inteira
 * (de um quadro antes da troca da Sora até 400 ms depois do último passo, a
 * limpeza dos atributos incluída), com a maior delas ("maior", só longtask). É a triagem da E4d: maior até 50 ms com a
 * CPU 4x quer dizer que nenhum passo da troca entrou no TBT. Devolve o registro.
 */
async function registrarTarefasDaTroca(page: Page, rotulo: string) {
  const registro = await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const historico = w["__historicoFontes"] as Array<{ valor: string | null; t: number }>;
    const blocos = w["__blocosDaInter"] as Array<{ t: number; marcou: boolean; naTela: boolean }>;
    const tarefas = w["__tarefasLongas"] as Array<{
      tipo: string;
      inicio: number;
      duracao: number;
    }>;
    const trocas = historico.slice(1);
    const inicio = (trocas[0]?.t ?? 0) - 16;
    const fim = Math.max(trocas[trocas.length - 1]?.t ?? 0, ...blocos.map((b) => b.t)) + 400;
    const naJanela = tarefas.filter((x) => x.inicio + x.duracao >= inicio && x.inicio <= fim);
    return {
      trocas: trocas.map((troca) => ({
        para: troca.valor ?? "sem marca",
        em: Math.round(troca.t),
      })),
      blocos: blocos.filter((b) => b.marcou).length,
      // na ordem da marcação, se cada bloco estava na primeira tela
      ordem: blocos.filter((b) => b.marcou).map((b) => b.naTela),
      janela: [Math.round(inicio), Math.round(fim)],
      maior: Math.max(0, ...naJanela.filter((x) => x.tipo === "longtask").map((x) => x.duracao)),
      tarefas: naJanela,
    };
  });
  console.log(`[fontes-tarefas-longas] ${rotulo} ${JSON.stringify(registro)}`);
  return registro;
}

const estado = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      noInicio: w["__fontesNoInicio"] as string | null,
      agora: document.documentElement.getAttribute("data-fontes"),
      pedidoEm: w["__pedidoEm"] as number | undefined,
      hidratadoNoPedido: w["__hidratadoNoPedido"] as boolean | undefined,
      lembrou: localStorage.getItem("brizu-fontes-no-cache"),
      preloads: document.querySelectorAll('link[rel="preload"][as="font"]').length,
    };
  });

test("primeira visita: as fontes só são pedidas depois de o serviço estar hidratado", async ({
  browser,
}) => {
  const contexto = await novoContexto(browser);
  try {
    const page = await abrir(contexto);
    // o carregador baixa as duas e tira a marca
    await page.waitForFunction(() => !document.documentElement.hasAttribute("data-fontes"));
    const e = await estado(page);
    expect(e.noInicio).toBe("adiadas");
    expect(e.preloads).toBe(0);
    // no /agendar, de uma vez (trocaEmPartes): a marca sai num passo só, sem blocos
    expect(await historicoDaMarca(page)).toEqual(["adiadas", null]);
    const registro = await registrarTarefasDaTroca(page, ROTA);
    expect(registro.blocos, "o /agendar trocou por blocos").toBe(0);
    // lembra quando carregou (a validade do cache conta daí)
    expect(e.lembrou).toMatch(/^\d{13}$/);
    const pedidos = await pedidosDeFonte(page);
    expect(pedidos).toHaveLength(2);
    // quem pede as fontes é o carregador, depois da hidratação: no instante do
    // pedido o serviço já tinha o clique do React (ordem, sem folga de relógio);
    // sem o adiamento o CSS as pediria na primeira pintura, antes de
    // document.fonts.load
    expect(e.pedidoEm, "o carregador não pediu as fontes").toBeDefined();
    expect(e.hidratadoNoPedido, "as fontes foram pedidas antes de o serviço hidratar").toBe(true);
    for (const t of pedidos) expect(t).toBeGreaterThanOrEqual(Math.floor(e.pedidoEm!));

    // segunda visita: fontes no cache, entram direto, sem a marca
    const segunda = await abrir(contexto);
    const e2 = await estado(segunda);
    expect(e2.noInicio).toBeNull();
    await segunda.waitForFunction(() =>
      ["Inter", "Sora"].every((familia) =>
        [...document.fonts].some(
          (f) => f.family.replaceAll('"', "") === familia && f.status === "loaded",
        ),
      ),
    );
  } finally {
    await contexto.close();
  }
});

test("sem a lista de serviços (loja que não existe): as fontes carregam mesmo assim", async ({
  browser,
}) => {
  const contexto = await novoContexto(browser);
  try {
    const page = await contexto.newPage();
    await page.goto(`/agendar/e2e-loja-que-nao-existe-${Date.now()}`);
    // a página do /agendar não monta a lista; a carga vem da tela de erro ou do
    // caminho de reserva da raiz, e as fontes nunca ficam sem carregar
    await page.waitForFunction(() => !document.documentElement.hasAttribute("data-fontes"), null, {
      timeout: 30_000,
    });
    const e = await estado(page);
    expect(e.noInicio).toBe("adiadas");
    expect(e.pedidoEm, "o carregador não pediu as fontes").toBeDefined();
    expect(
      await page.evaluate(() =>
        ["Inter", "Sora"].every((familia) =>
          [...document.fonts].some(
            (f) => f.family.replaceAll('"', "") === familia && f.status === "loaded",
          ),
        ),
      ),
      "a Inter e a Sora carregadas",
    ).toBe(true);
  } finally {
    await contexto.close();
  }
});

test("economia de dados: as reservas ficam e as fontes nunca são pedidas", async ({ browser }) => {
  const contexto = await novoContexto(browser, true);
  try {
    const page = await abrir(contexto);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1_500);
    const e = await estado(page);
    expect(e.noInicio).toBe("adiadas");
    expect(e.agora).toBe("adiadas");
    expect(await pedidosDeFonte(page)).toEqual([]);
  } finally {
    await contexto.close();
  }
});

test("registro no celular com a CPU 4x mais lenta: a troca em partes e as tarefas longas em volta", async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "a CPU lenta é emulada pelo DevTools do Chromium");
  test.setTimeout(180_000);
  // home e funcionalidades adiam só no celular (E4a') e trocam em partes; o
  // /agendar adia sempre e troca de uma vez (trocaEmPartes)
  for (const rota of ["/", "/funcionalidades", ROTA]) {
    const emPartes = rota !== ROTA;
    const contexto = await novoContexto(browser);
    try {
      const page = await contexto.newPage();
      // como o Lighthouse no celular: sem isso o runner rápido não mostra tarefa longa
      const cdp = await contexto.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      const resposta = await page.goto(rota);
      expect(resposta?.status(), `${rota} respondeu`).toBe(200);
      // a troca termina limpa: sem a marca no <html> e sem atributo de bloco no DOM
      await page.waitForFunction(
        () =>
          !document.documentElement.hasAttribute("data-fontes") &&
          !document.querySelector("[data-fonte-pronta]"),
        null,
        {
          timeout: 60_000,
        },
      );
      expect(await historicoDaMarca(page), rota).toEqual(
        emPartes ? ["adiadas", "adiadas-inter", null] : ["adiadas", null],
      );
      // quem terminou foi o carregador (só ele lembra o cache), não a rede de
      // segurança de 30 s do script do <head>
      expect(
        await page.evaluate(() => localStorage.getItem("brizu-fontes-no-cache")),
        `${rota}: o carregador não terminou a troca`,
      ).toMatch(/^\d{13}$/);
      const registro = await registrarTarefasDaTroca(page, `${rota} cpu4x`);
      // o módulo da troca em partes só desce onde ela roda (import() junto com as fontes)
      expect(await baixouATroca(page), `${rota}: chunk da troca em partes`).toBe(emPartes);
      if (!emPartes) {
        expect(registro.blocos, `${rota}: o /agendar trocou por blocos`).toBe(0);
        continue;
      }
      // a Inter entrou por blocos (E4d), e não de uma vez com a saída da marca
      expect(registro.blocos, `${rota}: a Inter não entrou por blocos`).toBeGreaterThan(1);
      // a primeira tela antes: depois do primeiro bloco fora da tela, nenhum da tela
      const primeiroFora = registro.ordem.indexOf(false);
      if (primeiroFora >= 0)
        expect(
          registro.ordem.slice(primeiroFora),
          `${rota}: a primeira tela não veio antes`,
        ).not.toContain(true);
      expect(registro.ordem[0], `${rota}: o primeiro bloco não é da primeira tela`).toBe(true);
    } finally {
      await contexto.close();
    }
  }
});

test("CSS dos blocos no navegador: o bloco marcado já usa a Inter, os títulos dele seguem na Sora e o resto fica na reserva até a marca sair", async ({
  page,
}) => {
  const resposta = await page.goto("/");
  expect(resposta?.status()).toBe(200);
  const fontes = await page.evaluate(async () => {
    // a pilha calculada só diz a fonte desenhada se a face carregou: as duas carregadas antes
    await document.fonts.ready;
    const carregadas = {
      inter: await document.fonts.load('400 16px "Inter"').then((f) => f.length > 0),
      sora: await document.fonts.load('700 32px "Sora"').then((f) => f.length > 0),
    };
    const familia = (el: Element | null) => (el ? getComputedStyle(el).fontFamily : null);
    const html = document.documentElement;
    const blocos = [...document.querySelectorAll("main > *")];
    const comTexto = (bloco: Element | undefined) => bloco?.querySelector("p") ?? null;
    const [marcado, outro] = [blocos[0], blocos.find((b, i) => i > 0 && comTexto(b))];
    // estado do meio da troca: a Sora entrou, a Inter ainda na reserva; um bloco marcado
    html.setAttribute("data-fontes", "adiadas-inter");
    marcado!.setAttribute("data-fonte-pronta", "");
    const meio = {
      texto: familia(comTexto(marcado)),
      titulo: familia(marcado!.querySelector("h1, h2")),
      fora: familia(comTexto(outro)),
    };
    html.removeAttribute("data-fontes");
    return { carregadas, meio, depois: { fora: familia(comTexto(outro)) } };
  });
  expect(fontes.carregadas, "Inter e Sora carregadas (a pilha é a fonte desenhada)").toEqual({
    inter: true,
    sora: true,
  });
  expect(fontes.meio.texto, "texto do bloco marcado").toMatch(/^"?Inter"?,/);
  expect(fontes.meio.titulo, "título do bloco marcado").toMatch(/^"?Sora"?,/);
  expect(fontes.meio.fora, "texto fora do bloco").toMatch(/^"?Inter Fallback"?,/);
  expect(fontes.depois.fora, "texto fora do bloco, sem a marca").toMatch(/^"?Inter"?,/);
});

test("/planos no celular: o preload das duas fontes continua e nenhuma marca", async ({
  browser,
}) => {
  const contexto = await novoContexto(browser);
  try {
    const page = await contexto.newPage();
    const resposta = await page.goto("/planos");
    expect(resposta?.status()).toBe(200);
    // sem media: o preload vale também no celular (nas páginas que adiam, ele
    // leva a media de tela larga e a contagem sozinha não veria a diferença)
    await expect(page.locator('link[rel="preload"][as="font"]')).toHaveCount(2);
    await expect(page.locator('link[rel="preload"][as="font"]:not([media])')).toHaveCount(2);
    const e = await estado(page);
    expect(e.noInicio).toBeNull();
    expect(e.agora).toBeNull();
    // nenhum script das fontes no documento, e o chunk da troca não desce
    expect(await scriptsDasFontes(page)).toBe(0);
    await page.waitForLoadState("networkidle");
    expect(await baixouATroca(page)).toBe(false);
  } finally {
    await contexto.close();
  }
});

test("celular: de /planos para a home pela navegação do app, sem aviso de hidratação, as fontes entram pelo caminho seguro", async ({
  browser,
}) => {
  const contexto = await novoContexto(browser);
  try {
    const page = await contexto.newPage();
    const avisos: string[] = [];
    page.on("console", (m) => {
      if (/hydrat|did not match|server rendered/i.test(m.text())) avisos.push(m.text());
    });
    page.on("pageerror", (erro) => avisos.push(erro.message));
    // a home aberta direto leva o script dela (um só), e hidrata sem aviso
    expect((await page.goto("/"))?.status()).toBe(200);
    expect(await scriptsDasFontes(page)).toBe(1);
    await page.waitForLoadState("networkidle");
    // o /planos aberto direto não leva script; dele, a home pela navegação do app
    expect((await page.goto("/planos"))?.status()).toBe(200);
    await page.waitForLoadState("networkidle");
    await page.locator('header a[href="/"]').first().click();
    await page.waitForURL((url) => url.pathname === "/");
    // o script só roda na carga: sem marca, a home não adia e as fontes vêm
    // pelo CSS, como em qualquer navegação interna; e o <head> não troca de script
    await page.waitForFunction(() =>
      ["Inter", "Sora"].every((familia) =>
        [...document.fonts].some(
          (f) => f.family.replaceAll('"', "") === familia && f.status === "loaded",
        ),
      ),
    );
    expect(
      await page.evaluate(() => document.documentElement.getAttribute("data-fontes")),
    ).toBeNull();
    expect(await scriptsDasFontes(page)).toBe(0);
    expect(avisos, "aviso de hidratação ou erro na página").toEqual([]);
  } finally {
    await contexto.close();
  }
});

test("página pública de marca: o preload das fontes continua", async ({ page }) => {
  const resposta = await page.goto("/");
  expect(resposta?.status()).toBe(200);
  await expect(page.locator('link[rel="preload"][as="font"]')).toHaveCount(2);
  expect(
    await page.evaluate(() => document.documentElement.getAttribute("data-fontes")),
  ).toBeNull();
});
