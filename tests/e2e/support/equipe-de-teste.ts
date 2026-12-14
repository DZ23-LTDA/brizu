/**
 * Login da EQUIPE DE TESTE no e2e: o único módulo de login dos specs.
 *
 * Três usos:
 *   1. a dona da semente do CI, numa sessão por worker (axe-logado, mídia):
 *
 *        import { test, expect } from "./support/equipe-de-teste";
 *        test("...", async ({ browser, sessaoDaDona }) => {
 *          const ctx = await browser.newContext({ storageState: sessaoDaDona });
 *        });
 *
 *   2. qualquer conta num navegador novo, com o tamanho de tela pedido (a dona e
 *      a recepção da agenda): navegadorLogado(browser, { email, senha, contexto });
 *   3. o login numa página já aberta (o agendamento): entrar(page, email, senha, contexto).
 *
 * As contas e as senhas vêm das fixtures do banco local, que sorteiam a senha NO
 * BANCO pelo trecho comum tests/e2e/fixtures/login-por-senha.sql; o executor de
 * cada spec (scripts/e2e/*-banco-local.sh) as exporta. Sem elas o teste falha,
 * nunca pula em silêncio. Nenhuma credencial vai para o Git, para argumento de
 * processo ou para o log: uma falha no login sai sem a senha (o call log do
 * Playwright traz o valor de fill(...)).
 */
import {
  expect,
  test as base,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from "@playwright/test";

import { assertMutableE2ETarget, requireE2EEnv } from "./safety";

/**
 * Entra com e-mail e senha e, se a conta tiver mais de um contexto, escolhe o pedido.
 * Qualquer falha sai como um erro novo, sem a senha na mensagem nem na pilha, e sem
 * o erro original em `cause`.
 */
export async function entrar(page: Page, email: string, senha: string, contexto: RegExp) {
  try {
    await page.goto("/login");
    await page.waitForSelector("#email:not([disabled])", { timeout: 120_000 });
    await page.locator("#email").fill(email);
    await page.locator("#password").fill(senha);
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
    if (/escolher-contexto/.test(page.url())) {
      await page.getByText(contexto).first().click();
      await expect(page).not.toHaveURL(/escolher-contexto/, { timeout: 60_000 });
    }
  } catch (erro) {
    throw new Error(`o login falhou: ${semSenha(erro, senha)}`);
  }
}

/** Texto do erro (mensagem e pilha) com toda ocorrência da senha trocada por um marcador. */
export function semSenha(erro: unknown, senha: string): string {
  const texto = erro instanceof Error ? `${erro.message}\n${erro.stack ?? ""}` : String(erro);
  return senha ? texto.split(senha).join("<senha omitida>") : texto;
}

/**
 * Navegador novo (sem cookies), no fuso e na língua de quem usa, com o tamanho de
 * tela pedido (celular = 390 x 844 com toque; senão 1280 x 800), já logado no
 * contexto pedido. Quem chama fecha o contexto.
 */
export async function navegadorLogado(
  browser: Browser,
  opcoes: { email: string; senha: string; contexto: RegExp; celular?: boolean; baseURL?: string },
) {
  const contexto = await browser.newContext({
    baseURL: opcoes.baseURL ?? base.info().project.use.baseURL,
    timezoneId: "America/Sao_Paulo",
    locale: "pt-BR",
    ...(opcoes.celular
      ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
      : { viewport: { width: 1280, height: 800 } }),
  });
  try {
    const page = await contexto.newPage();
    await entrar(page, opcoes.email, opcoes.senha, opcoes.contexto);
    return { contexto, page };
  } catch (erro) {
    await contexto.close();
    throw erro;
  }
}

/**
 * `test` com a sessão da DONA DA SEMENTE (loja ci-semente-loja-a), feita uma vez
 * por worker: cada teste abre o próprio contexto com ela. A dona e a senha vêm de
 * tests/e2e/fixtures/agendamento-cliente-e-dona.sql, pelo
 * scripts/e2e/agendamento-banco-local.sh (E2E_DONA_EMAIL, E2E_DONA_SENHA).
 */
export const test = base.extend<
  Record<never, never>,
  { sessaoDaDona: BrowserContextOptions["storageState"] }
>({
  sessaoDaDona: [
    async ({ browser }, use, workerInfo) => {
      assertMutableE2ETarget("owner panel session");
      const ctx = await browser.newContext({ baseURL: workerInfo.project.use.baseURL });
      const page = await ctx.newPage();
      await entrar(
        page,
        requireE2EEnv("E2E_DONA_EMAIL"),
        requireE2EEnv("E2E_DONA_SENHA"),
        /\(dono\)/i,
      );
      await expect(page).toHaveURL(/\/admin/);
      const sessao = await ctx.storageState();
      await ctx.close();
      await use(sessao);
    },
    { scope: "worker", timeout: 180_000 },
  ],
});

export { expect };
