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
 * - página pública de marca: o preload continua.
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

/** Quando cada fonte da marca foi pedida (ms desde a navegação). */
function pedidosDeFonte(page: Page) {
  return page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter((e) => /\/fonts\/(inter|sora)-latin\.woff2/.test(e.name))
      .map((e) => Math.round(e.startTime)),
  );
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

test("página pública de marca: o preload das fontes continua", async ({ page }) => {
  const resposta = await page.goto("/");
  expect(resposta?.status()).toBe(200);
  await expect(page.locator('link[rel="preload"][as="font"]')).toHaveCount(2);
  expect(
    await page.evaluate(() => document.documentElement.getAttribute("data-fontes")),
  ).toBeNull();
});
