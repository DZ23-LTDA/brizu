import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import {
  abrirContexto,
  carregarTela,
  LARGURAS,
  TEMAS,
  type Largura,
  type Tema,
} from "./support/axe";
import { capturar, CHROMIUM_EM_PORTUGUES } from "./support/capturas";
import { requireE2EEnv } from "./support/safety";

/**
 * Capturas das páginas PÚBLICAS para a revisão da hierarquia editorial: a home, os
 * planos, as funcionalidades, o blog (índice e um artigo com subtítulos, lista e
 * parágrafo longo, o post de tests/e2e/fixtures/blog-publicado.sql), o /sobre, os
 * termos, a política e o cartão da Sofia aberto sobre a home. Saem em 390 e 1280 px, nos dois
 * temas, página inteira, sem sessão (como o visitante as vê). Nada é gravado: as
 * páginas só são lidas.
 *
 * A Sofia: o cartão abre sozinho uma vez por sessão, de 640 px para cima, aos 5 s.
 * Nas oito telas o convite já conta como feito (a chave da sessão gravada antes de
 * abrir): a mascote aparece, o cartão não, e a captura não depende do relógio. Na
 * nona, num contexto novo, em 1280 espera a abertura sozinha e em 390 (sem convite
 * automático) abre pelo clique. Com o movimento reduzido do contexto, a mascote fica
 * na imagem parada (sem vídeo, que a captura recusa).
 *
 * A captura é prova: a página sai como o visitante a vê, sem texto trocado. O domínio
 * público da marca que a home ("brizu.com.br/seu-negocio"), os termos e a política
 * ("O Brizu (brizu.com.br)") escrevem passa na conferência do executor pela exceção
 * estreita de scripts/e2e/conferir-capturas-publicas.mjs (enderecosDaMarca: o domínio
 * e a origem de MARCA com os caminhos fixos que o código escreve, como o
 * https://brizu.com.br/app do lembrete de exemplo da home; só literais, palavra inteira).
 *
 * O LCP da home e dos planos: medido em cada variação, numa aba nova de um contexto
 * novo (cache frio do navegador), pelo PerformanceObserver; é só registro, gravado em
 * lcp.jsonl (o executor junta em lcp.json). O valor não reprova; uma medição que
 * falta (ou sai sem valor), sim: o registro tem de estar completo.
 * Executor: scripts/e2e/homologacao-capturas-banco-local.sh (depois do PH-10).
 */

// 7 capturas e 2 medições por variação
test.describe.configure({ mode: "serial", timeout: 360_000 });
test.use(CHROMIUM_EM_PORTUGUES);
// nenhuma ação espera sem fim: um elemento que não aparece reprova em 1 min apontando
// o localizador, em vez de consumir o teto da variação (o padrão do Playwright é 0)
test.use({ actionTimeout: 60_000 });

// as chaves do FloatingWhatsApp (src/components/public/FloatingWhatsApp.tsx)
const CHAVE_CONVITE = "brizu-sofia-convite";
const ID_DO_CARTAO = "cartao-da-sofia";

// o título próprio de cada página (um título qualquer aceitaria a tela de erro)
const TITULOS = {
  home: /Brizu: salão, barbearia, estética e bem-estar/,
  planos: /O preço de um atendimento/,
  funcionalidades: /Menos falta/,
  blog: /Conhecimento para negócios de beleza e bem-estar/,
  artigo: /^Post de teste do axe$/,
  sobre: /^Sinal via Pix e lembretes no WhatsApp para negócios de beleza e bem-estar\.$/,
  termos: /^Termos de Uso$/,
  politica: /Política de Privacidade/,
} as const;

/** O convite automático da Sofia conta como já feito nesta sessão (o cartão não abre sozinho). */
async function conviteFeito(ctx: BrowserContext) {
  await ctx.addInitScript((chave) => {
    try {
      sessionStorage.setItem(chave, "1");
    } catch {
      /* sem sessionStorage */
    }
  }, CHAVE_CONVITE);
}

/** A mascote na tela (aparece aos 3 s) e o cartão fechado. */
async function sofiaFechada(page: Page) {
  await expect(page.getByRole("button", { name: "Sofia, suporte do Brizu" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.locator(`#${ID_DO_CARTAO}`)).toHaveCount(0);
}

/** A página montada e a mascote à vista com o cartão fechado. */
async function pronta(page: Page, tema: Tema, caminho: string, titulo: RegExp) {
  await carregarTela(page, caminho, titulo, tema);
  await sofiaFechada(page);
}

/** O LCP da página, numa aba nova de um contexto novo; só registro. */
async function medirLcp(ctx: BrowserContext, l: Largura, tema: Tema, caminho: string) {
  const page = await ctx.newPage();
  try {
    await page.goto(caminho, { waitUntil: "load" });
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    const lcp = await page.evaluate(
      () =>
        new Promise<{
          ms: number;
          elemento: string | null;
          tamanho: number;
          recurso: string | null;
        } | null>((resolver) => {
          let ultimo:
            | (PerformanceEntry & { size?: number; url?: string; element?: Element | null })
            | null = null;
          const po = new PerformanceObserver((lista) => {
            const e = lista.getEntries();
            ultimo = e[e.length - 1] ?? ultimo;
          });
          po.observe({ type: "largest-contentful-paint", buffered: true });
          setTimeout(() => {
            po.disconnect();
            if (!ultimo) return resolver(null);
            const url = ultimo.url ? new URL(ultimo.url, location.href) : null;
            resolver({
              ms: Math.round(ultimo.startTime),
              elemento: ultimo.element ? ultimo.element.tagName.toLowerCase() : null,
              tamanho: ultimo.size ?? 0,
              // da própria página, só o caminho; de fora, só "externo"
              recurso: url ? (url.origin === location.origin ? url.pathname : "externo") : null,
            });
          }, 1_000);
        }),
    );
    appendFileSync(
      join(requireE2EEnv("E2E_CAPTURAS"), "lcp.jsonl"),
      `${JSON.stringify({ pagina: caminho, largura: l.width, tema, lcp })}\n`,
    );
  } finally {
    await page.close();
  }
}

for (const tema of TEMAS)
  for (const l of LARGURAS)
    test(`capturas da homologação: páginas públicas, ${l.nome}, ${tema}`, async ({ browser }) => {
      requireE2EEnv("E2E_HOMOLOG_TOKEN");

      // o LCP primeiro, cada página no seu contexto novo (nada em cache); o convite da
      // Sofia já feito, para o cartão (que abre aos 5 s) não virar o candidato do LCP
      for (const caminho of ["/", "/planos"]) {
        const ctx = await abrirContexto(browser, l, tema);
        try {
          await conviteFeito(ctx);
          await medirLcp(ctx, l, tema, caminho);
        } finally {
          await ctx.close();
        }
      }

      // as oito telas, com o convite da Sofia já feito nesta sessão
      const ctx = await abrirContexto(browser, l, tema);
      try {
        await conviteFeito(ctx);
        const page = await ctx.newPage();
        await pronta(page, tema, "/", TITULOS.home);
        await capturar(page, l, tema, "home", "pagina-inteira");
        await pronta(page, tema, "/planos", TITULOS.planos);
        await capturar(page, l, tema, "planos", "pagina-inteira");
        await pronta(page, tema, "/funcionalidades", TITULOS.funcionalidades);
        await capturar(page, l, tema, "funcionalidades", "pagina-inteira");
        await pronta(page, tema, "/blog", TITULOS.blog);
        await capturar(page, l, tema, "blog", "indice");
        await pronta(page, tema, "/blog/post-de-teste-axe", TITULOS.artigo);
        await capturar(page, l, tema, "blog", "artigo");
        await pronta(page, tema, "/sobre", TITULOS.sobre);
        await capturar(page, l, tema, "sobre", "pagina-inteira");
        await pronta(page, tema, "/termos", TITULOS.termos);
        await capturar(page, l, tema, "termos", "pagina-inteira");
        await pronta(page, tema, "/politica", TITULOS.politica);
        await capturar(page, l, tema, "politica", "pagina-inteira");
      } finally {
        await ctx.close();
      }

      // o cartão da Sofia aberto sobre a home: contexto novo, sem o convite feito
      const sofia = await abrirContexto(browser, l, tema);
      try {
        const page = await sofia.newPage();
        await carregarTela(page, "/", TITULOS.home, tema);
        const botao = page.getByRole("button", { name: "Sofia, suporte do Brizu" });
        await expect(botao).toBeVisible({ timeout: 20_000 });
        const cartao = page.getByRole("group", { name: "Sofia · Suporte do Brizu" });
        // de 640 px para cima o cartão abre sozinho (aos 5 s); no celular, pelo clique
        if (l.celular) await botao.click();
        await expect(cartao).toBeVisible({ timeout: 20_000 });
        await expect(botao).toHaveAttribute("aria-expanded", "true");
        await capturar(page, l, tema, "sofia", "cartao-aberto-na-home");
      } finally {
        await sofia.close();
      }
      appendFileSync(
        requireE2EEnv("E2E_HOMOLOG_MARCA_PUB"),
        `${l.width}-${tema}:${process.env.E2E_HOMOLOG_TOKEN}\n`,
      );
    });
