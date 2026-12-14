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
 * processo ou para o log, e a senha não vai para o trace nem para os artefatos
 * do CI: o login é pela API, fora do navegador (sessao-pela-api.ts). Uma falha
 * no login sai sem a senha. Prova: scripts/e2e/conferir-trace-sem-senha.mjs
 * sobre o trace de tests/e2e/login-sem-senha-no-trace.spec.ts, que falha de
 * propósito.
 */
import {
  expect,
  test as base,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from "@playwright/test";

import { assertMutableE2ETarget, requireE2EEnv } from "./safety";
import {
  chaveDaSessao,
  nomeDaLoja,
  rotuloDoContexto,
  sessaoPelaApi,
  urlDoSupabase,
  valorDaSessao,
} from "./sessao-pela-api";

/**
 * Entra com e-mail e senha e, se a conta tiver mais de um contexto, escolhe o pedido.
 *
 * O login é PELA API (sessao-pela-api.ts), fora do navegador: a senha não passa
 * pelo Playwright e não vai para o trace nem para os artefatos do CI. A sessão
 * entra no localStorage do app (onde o supabase-js a guarda) e o contexto é
 * escolhido pela tela, como a pessoa faz; no fim, o contexto ATIVO tem de ser o
 * pedido (com um contexto só, o app entra sozinho). Qualquer falha sai como um
 * erro novo, sem a senha na mensagem nem na pilha, e sem o erro original em `cause`.
 */
export async function entrar(page: Page, email: string, senha: string, pedido: RegExp) {
  // sem as flags g e y: com elas, RegExp.test guarda posição entre chamadas
  const contexto = new RegExp(pedido.source, pedido.flags.replace(/[gy]/g, ""));
  try {
    const sessao = await sessaoPelaApi(email, senha);
    // a origem do app, ainda sem sessão (/login não redireciona quem não entrou);
    // sai também um contexto ativo antigo, para a conferência do fim valer
    await page.goto("/login", { timeout: 120_000 });
    await page.evaluate(
      ([chave, valor]) => {
        window.localStorage.setItem(chave, valor);
        window.localStorage.removeItem("dz23.active_context_key");
      },
      [chaveDaSessao(urlDoSupabase()), valorDaSessao(sessao)] as const,
    );
    await page.goto("/escolher-contexto", { timeout: 120_000 });
    // com um contexto só o app entra sozinho; com mais de um, a escolha é pela tela
    const opcoes = page.getByText(contexto);
    const opcao = opcoes.first();
    const esperas = [
      page.waitForURL((url) => !/^\/(escolher-contexto|login)/.test(url.pathname), {
        timeout: 60_000,
      }),
      opcao.waitFor({ state: "visible", timeout: 60_000 }),
      page.waitForURL(/\/login/, { timeout: 60_000 }),
    ];
    // as esperas que perdem a corrida não podem virar rejeição solta depois
    for (const espera of esperas) espera.catch(() => {});
    await Promise.race(esperas);
    if (/\/login/.test(new URL(page.url()).pathname)) {
      throw new Error(
        "o app não reconheceu a sessão injetada (confira se E2E_SUPABASE_URL é o VITE_SUPABASE_URL do app)",
      );
    }
    if (/escolher-contexto/.test(page.url())) {
      // a escolha tem de ser única: duas lojas com o mesmo papel deixariam o
      // teste entrar na loja errada sem perceber
      const quantas = await opcoes.count();
      if (quantas !== 1) {
        throw new Error(
          `a escolha de contexto não é única: ${quantas} opções casam com ${contexto}`,
        );
      }
      await opcao.click();
      await expect(page).not.toHaveURL(/escolher-contexto/, { timeout: 60_000 });
    }
    // o contexto ATIVO tem de ser o pedido: com um contexto só o app entra
    // sozinho, e entrar logado no contexto errado não pode passar calado. O
    // rótulo é montado como o app monta, da chave que ele grava e do nome da loja
    await expect
      .poll(() => page.evaluate(() => window.localStorage.getItem("dz23.active_context_key")), {
        timeout: 30_000,
      })
      .not.toBeNull();
    const chaveAtiva = await page.evaluate(() =>
      window.localStorage.getItem("dz23.active_context_key"),
    );
    const loja = chaveAtiva?.split(":")[2] ?? "";
    const nome = loja && loja !== "-" ? await nomeDaLoja(loja, sessao) : null;
    if (loja && loja !== "-" && !nome) {
      throw new Error(`não consegui ler o nome da loja ${loja} para conferir o contexto`);
    }
    const rotulo = rotuloDoContexto(chaveAtiva, nome);
    if (!rotulo || !contexto.test(rotulo)) {
      throw new Error(`entrou no contexto "${rotulo ?? chaveAtiva}", e o pedido era ${contexto}`);
    }
    if (/\/login/.test(new URL(page.url()).pathname)) {
      throw new Error("o app voltou para o login depois de escolher o contexto");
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
