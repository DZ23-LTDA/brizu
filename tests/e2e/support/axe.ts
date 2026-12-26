/**
 * Scanner WCAG 2.2 AA (axe-core) das telas do e2e (dimensão 6, M01).
 *
 * Violação "critical" ou "serious" reprova, com regra, tela e elemento na
 * mensagem. "moderate" e "minor" vão para o relatório
 * (test-results/axe/*.json e o resumo do job). Nenhuma regra é desligada e
 * nenhum seletor é excluído.
 *
 * Scanner não é conformidade: teclado, leitor de tela e contraste sobre foto
 * (contraste-foto.spec.ts) são conferidos à parte.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { anonimizarCaminho } from "../../support/rotas-do-app";
import AxeBuilder from "@axe-core/playwright";
import { semScriptBloqueado, vigiarScriptsBloqueados } from "./csp";
import {
  expect,
  test,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from "@playwright/test";

export const TEMAS = ["light", "dark"] as const;
export const LARGURAS = [
  { nome: "celular 390", width: 390, height: 844, celular: true },
  { nome: "desktop 1280", width: 1280, height: 800, celular: false },
] as const;
export type Tema = (typeof TEMAS)[number];
export type Largura = { nome: string; width: number; height: number; celular: boolean };

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const GRAVES = new Set(["critical", "serious"]);
const PASTA = join("test-results", "axe");
// escolha de cookies já feita (só os essenciais), como src/lib/conta/consentimento.ts
// grava: sem ela o aviso cobre parte de toda tela medida
const CHAVE_CONSENTIMENTO = "brizu-consentimento-v1";

/** Contexto novo na largura e no tema pedidos, com os cookies já respondidos. */
export async function abrirContexto(
  browser: Browser,
  l: Largura,
  tema: Tema,
  {
    storageState,
    serviceWorkers,
  }: Pick<BrowserContextOptions, "storageState" | "serviceWorkers"> = {},
) {
  const uso = test.info().project.use;
  const ctx = await browser.newContext({
    baseURL: uso.baseURL,
    locale: uso.locale,
    timezoneId: uso.timezoneId,
    viewport: { width: l.width, height: l.height },
    isMobile: l.celular,
    hasTouch: l.celular,
    // animação de entrada em andamento daria contraste de um quadro no meio dela
    reducedMotion: "reduce",
    storageState,
    // "block" quando o teste precisa ver (e interceptar) toda requisição da página:
    // a do service worker escaparia do page.route
    serviceWorkers,
  });
  await ctx.addInitScript(
    ({ tema, chave }) => {
      try {
        localStorage.setItem("vite-ui-theme", tema);
        localStorage.setItem(
          chave,
          JSON.stringify({ valor: "recusado", versao: 1, em: Date.now() }),
        );
      } catch {
        /* sem localStorage */
      }
    },
    { tema, chave: CHAVE_CONSENTIMENTO },
  );
  await vigiarScriptsBloqueados(ctx);
  return ctx;
}

/**
 * Espera a tela montada no tema pedido: o título esperado, nenhum indicador de
 * carregamento e o DOM no estado final (sem transição nem animação).
 */
export async function carregarTela(page: Page, caminho: string, titulo: RegExp, tema: Tema) {
  await page.goto(caminho, { waitUntil: "domcontentloaded" });
  const tituloDaTela = page.getByRole("heading", { level: 1, name: titulo }).first();
  await expect(tituloDaTela).toBeAttached({
    timeout: 90_000,
  });
  expect(new URL(page.url()).pathname, "a tela medida tem de ser a pedida").toBe(
    new URL(caminho, "http://x").pathname,
  );
  await expect(page.locator("html")).toHaveAttribute("data-theme", tema);
  // realtime e medições mantêm conexões abertas em algumas telas: o teto vale
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  await expect(page.locator(".animate-spin, .animate-pulse")).toHaveCount(0, { timeout: 30_000 });
  await page.addStyleTag({
    content: "*,*::before,*::after{transition:none!important;animation:none!important}",
  });
  // percorre a página: o que só aparece ao entrar na tela (revelação, imagem
  // adiada) tem de estar montado quando o scanner passar
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += window.innerHeight) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 100));
    }
    window.scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 300));
  });
  // o título ainda é o da tela pedida, já hidratada: o h1 do HTML do servidor
  // aparece antes da hidratação, e uma falha dela troca a página pelo
  // ErrorComponent da raiz; sem esta conferência o axe e as medidas varriam a
  // tela de erro (caso /sem-acesso sem o cliente do Supabase). O React marca
  // cada nó que assume (chave __reactFiber$): espera um h1 assumido, que é o da
  // tela ou o da tela de erro, e dois quadros para os efeitos rodarem
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll("h1")].some((h) =>
        Object.keys(h).some((k) => k.startsWith("__reactFiber$")),
      ),
    null,
    { timeout: 30_000 },
  );
  await page.evaluate(
    () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))),
  );
  // uma leitura só, sem nova espera: a hidratação já assentou
  expect(
    await tituloDaTela.count(),
    "a tela pedida virou outra depois de hidratar",
  ).toBeGreaterThan(0);
}

/**
 * Prova em tempo de execução da cobertura: cada varredura do axe grava o caminho da tela em que
 * rodou (só o pathname, sem busca nem hash) num arquivo por ORIGEM (grupo da matriz do e2e do
 * agendamento, banco descartável ou contraste), na pasta axe-rotas/. Fica FORA de test-results/
 * porque o Playwright limpa essa pasta a cada `playwright test`: lá só sobrava o registro da última
 * rodada de cada grupo. Cada job sobe a pasta como artefato axe-rotas-<origem>; o job
 * cobertura-axe-registro junta as origens e reprova página que nenhuma varredura tocou
 * (tests/unit/cobertura-axe-registro.test.ts).
 */
const PASTA_ROTAS = process.env.E2E_AXE_ROTAS_DIR ?? "axe-rotas";
const ORIGEM = () => process.env.E2E_ROTAS_ORIGEM ?? `grupo-${process.env.E2E_GRUPO ?? "todos"}`;

function registrarRota(page: Page) {
  const url = page.url();
  if (!/^https?:/.test(url)) return;
  mkdirSync(PASTA_ROTAS, { recursive: true });
  appendFileSync(
    join(PASTA_ROTAS, `rotas-${ORIGEM()}.txt`),
    `${anonimizarCaminho(new URL(url).pathname)}\n`,
  );
}

/** Roda o axe na tela atual, grava o relatório e reprova em violação grave. */
export async function conferirAxe(page: Page, rotulo: string) {
  const { violations, passes, incomplete } = await new AxeBuilder({ page })
    .withTags(TAGS)
    .analyze();
  // toda tela que passa pelo axe também passa pela CSP: nenhum script do app bloqueado
  await semScriptBloqueado(page, rotulo);
  // sem falso verde: o scanner precisa ter conferido alguma coisa
  expect(passes.length, `${rotulo}: o axe não conferiu nada`).toBeGreaterThan(0);
  const achados = violations.map((v) => ({
    regra: v.id,
    // sem nível informado conta como grave: na dúvida o teste reprova
    impacto: v.impact ?? "serious",
    ajuda: v.help,
    elementos: v.nodes.map((n) => ({
      seletor: n.target.join(" "),
      porque: (n.failureSummary ?? "").replace(/\s+/g, " "),
    })),
  }));
  // o que o axe não consegue decidir (ex.: contraste sobre foto) não reprova,
  // mas fica registrado para conferência manual
  const inconclusivos = incomplete.map((v) => ({ regra: v.id, elementos: v.nodes.length }));
  registrarRota(page);
  mkdirSync(PASTA, { recursive: true });
  // "/" sozinho sumiria do nome do arquivo
  const arquivo = rotulo
    .replace(/^\/ /, "inicio ")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-|-$/g, "");
  writeFileSync(
    join(PASTA, `${arquivo}.json`),
    JSON.stringify({ rotulo, achados, inconclusivos }, null, 2),
  );

  const leves = achados.filter((a) => !GRAVES.has(a.impacto));
  if (leves.length && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      leves
        .map((a) => `- axe ${a.impacto}: \`${a.regra}\` em ${rotulo} (${a.elementos.length})\n`)
        .join(""),
    );
  }
  const graves = achados
    .filter((a) => GRAVES.has(a.impacto))
    .flatMap((a) =>
      a.elementos.map((e) => `${a.impacto} ${a.regra}: ${e.seletor} — ${e.porque.slice(0, 200)}`),
    );
  expect(graves, `${rotulo}:\n${graves.join("\n")}`).toEqual([]);
}
