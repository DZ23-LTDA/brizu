/**
 * Sessão da DONA DE TESTE para os specs que precisam do painel logado.
 *
 * Como usar:
 *
 *   import { test, expect } from "./support/dona-de-teste";
 *
 *   test("...", async ({ browser, sessaoDaDona }) => {
 *     const ctx = await browser.newContext({ storageState: sessaoDaDona });
 *   });
 *
 * O login acontece uma vez por worker; cada teste abre o próprio contexto com
 * a sessão pronta.
 *
 * De onde vem a dona: da semente do banco local
 * (scripts/ci/semear-banco-descartavel.sql, loja ci-semente-loja-a) mais a
 * fixture tests/e2e/fixtures/agendamento-cliente-e-dona.sql, que sorteia a
 * senha no banco. Por isso o spec tem de ser chamado de dentro de
 * scripts/e2e/agendamento-banco-local.sh (PC e job banco-descartavel do CI),
 * que exporta E2E_DONA_EMAIL, E2E_DONA_SENHA e as variáveis de
 * assertMutableE2ETarget. Sem elas o teste falha; nunca pula em silêncio.
 * Nenhuma credencial vai para o Git, para argumento de processo ou para o log.
 */
import { expect, test as base, type BrowserContextOptions } from "@playwright/test";

import { entrar } from "./entrar";
import { assertMutableE2ETarget, requireE2EEnv } from "./safety";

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
