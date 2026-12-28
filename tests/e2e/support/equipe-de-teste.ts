/**
 * Login da EQUIPE DE TESTE no e2e: o único módulo de login dos specs.
 *
 * Usos (todo login dos specs passa por aqui; nenhum spec monta a sessão à mão):
 *   1. a dona da semente do CI, numa sessão por worker (axe-logado, mídia):
 *
 *        import { test, expect } from "./support/equipe-de-teste";
 *        test("...", async ({ browser, sessaoDaDona }) => {
 *          const ctx = await browser.newContext({ storageState: sessaoDaDona });
 *        });
 *
 *   2. qualquer conta num navegador novo, com o tamanho de tela pedido (a dona e
 *      a recepção da agenda): navegadorLogado(browser, { email, senha, contexto });
 *   3. o login numa página já aberta (o agendamento): entrar(page, email, senha, contexto);
 *   4. o fluxo inteiro num navegador logado que fecha no fim (as jornadas de
 *      pagamento): comoConta(browser, { email, senha, contexto }, async (page) => {...});
 *   5. só a sessão, sem escolher contexto: injetarSessao(page, email, senha) (a
 *      plataforma, que ainda pede o segundo fator) e sessaoAoAbrir(ctx, email,
 *      senha, contextoAtivo) (a sessão e o contexto gravados antes de a página abrir).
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
  type BrowserContext,
  type BrowserContextOptions,
  type Locator,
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
    const sessao = await gravarSessao(page, email, senha);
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

/** Chave em que o app guarda o contexto ativo (perfil e loja). */
const CONTEXTO_ATIVO = "dz23.active_context_key";

/**
 * Pede a sessão pela API e a grava no localStorage do app, sem contexto ativo.
 * A página vai antes à origem do app, num arquivo em que o app não roda: em /login,
 * ele acharia a sessão recém-gravada e abriria a tela do segundo fator por cima do
 * próximo goto. Sem a proteção da senha nos erros: quem chama protege.
 */
async function gravarSessao(page: Page, email: string, senha: string) {
  const sessao = await sessaoPelaApi(email, senha);
  await page.goto("/robots.txt", { timeout: 120_000 });
  // sai também um contexto ativo antigo, para a conferência do entrar() valer
  await page.evaluate(
    ([chave, valor, contextoAtivo]) => {
      window.localStorage.setItem(chave, valor);
      window.localStorage.removeItem(contextoAtivo);
    },
    [chaveDaSessao(urlDoSupabase()), valorDaSessao(sessao), CONTEXTO_ATIVO] as const,
  );
  return sessao;
}

/**
 * Só a sessão, sem escolher contexto (a página fica fora do app, com a sessão
 * gravada): para quem ainda tem um passo antes do painel, como o segundo fator
 * da plataforma. Erro sai sem a senha.
 */
export async function injetarSessao(page: Page, email: string, senha: string) {
  try {
    await gravarSessao(page, email, senha);
  } catch (erro) {
    throw new Error(`o login falhou: ${semSenha(erro, senha)}`);
  }
}

/**
 * A sessão e o contexto ativo gravados no localStorage por um init script do
 * contexto do navegador: a primeira tela já carrega logada no contexto pedido,
 * sem passar por /escolher-contexto. O script roda a CADA carregamento de página
 * (é assim no Playwright): um fluxo que troque de contexto ou saia e recarregue
 * volta a esta sessão; para isso, use entrar(). `contextoAtivo` é a chave que o
 * app grava (ex.: "admin:owner:<loja>"). Erro do login sai sem a senha.
 */
export async function sessaoAoAbrir(
  ctx: BrowserContext,
  email: string,
  senha: string,
  contextoAtivo: string,
) {
  let sessao: Awaited<ReturnType<typeof sessaoPelaApi>>;
  try {
    sessao = await sessaoPelaApi(email, senha);
  } catch (erro) {
    throw new Error(`o login falhou: ${semSenha(erro, senha)}`);
  }
  // o script leva a sessão, nunca a senha: o erro dele sobe como veio
  await ctx.addInitScript(
    ({ chave, valor, contexto, chaveDoContexto }) => {
      localStorage.setItem(chave, valor);
      localStorage.setItem(chaveDoContexto, contexto);
    },
    {
      chave: chaveDaSessao(urlDoSupabase()),
      valor: valorDaSessao(sessao),
      contexto: contextoAtivo,
      chaveDoContexto: CONTEXTO_ATIVO,
    },
  );
}

/** Texto do erro (mensagem e pilha) com toda ocorrência da senha trocada por um marcador. */
function semSenha(erro: unknown, senha: string): string {
  const texto = erro instanceof Error ? `${erro.message}\n${erro.stack ?? ""}` : String(erro);
  return senha ? texto.split(senha).join("<senha omitida>") : texto;
}

/**
 * Só para os testes do PRÓPRIO formulário (o login e o cadastro, que têm de
 * digitar a senha): põe o valor no campo pelo setter nativo e o evento "input"
 * (o que o React escuta), sem fill(): o título da ação no relatório não leva o
 * valor. O argumento do evaluate entra no trace; por isso quem usa isto roda com
 * `test.use({ trace: "off" })` no topo do arquivo, e envia com
 * enviarEApagarSenha (a prova do executor confere o relatório e os artefatos).
 */
export async function preencherSemRastro(campo: Locator, valor: string) {
  await preencher(campo, valor);
}

/**
 * Depois de enviar o formulário, espera a resposta do Auth (o caminho dado) e
 * apaga toda senha da tela, ANTES de qualquer conferência que possa falhar: o
 * retrato da página que o Playwright grava na falha (error-context.md, também
 * no relatório) mostra o valor dos campos, com ou sem trace. Apaga em qualquer
 * desfecho; depois, falha se o Auth não respondeu em 20 s (o envio não chegou)
 * ou se ainda houver senha na tela (a página que já saiu do formulário não tem
 * campo de senha e passa).
 */
export async function enviarEApagarSenha(page: Page, enviar: () => Promise<void>, caminho: RegExp) {
  const resposta = page.waitForResponse((r) => caminho.test(r.url()), { timeout: 20_000 });
  resposta.catch(() => {});
  let respondeu = false;
  let restantes = -1;
  try {
    await enviar();
    respondeu = (await resposta.catch(() => null)) !== null;
  } finally {
    // em QUALQUER desfecho (inclusive o clique que falha): pelo setter nativo e
    // o evento "input", o estado do formulário também fica vazio, e uma nova
    // renderização (a mensagem de erro) não devolve o valor
    restantes = await page
      .evaluate(() => {
        const definir = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        const campos = [...document.querySelectorAll<HTMLInputElement>('input[type="password"]')];
        for (const campo of campos) {
          definir?.call(campo, "");
          campo.dispatchEvent(new Event("input", { bubbles: true }));
        }
        return campos.filter((campo) => campo.value !== "").length;
      })
      // erro na limpeza: só conta como "sem campo" se a página saiu do
      // formulário (o login deu certo e navegou); ainda em /login, conta como
      // senha que pode ter ficado na tela
      .catch(() => (/^\/login/.test(new URL(page.url()).pathname) ? 1 : 0));
  }
  if (!respondeu) throw new Error(`o Auth não respondeu ao envio (${caminho})`);
  if (restantes > 0) throw new Error("a senha não saiu da tela depois do envio");
}

async function preencher(campo: Locator, valor: string) {
  await campo.evaluate((elemento, texto) => {
    const entrada = elemento as HTMLInputElement;
    const definir = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    definir?.call(entrada, texto);
    entrada.dispatchEvent(new Event("input", { bubbles: true }));
  }, valor);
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
 * Roda `fluxo` num navegador novo, logado no contexto pedido (navegadorLogado), e
 * fecha o navegador no fim, com ou sem erro.
 */
export async function comoConta(
  browser: Browser,
  opcoes: Parameters<typeof navegadorLogado>[1],
  fluxo: (page: Page) => Promise<void>,
) {
  const { contexto, page } = await navegadorLogado(browser, opcoes);
  try {
    await fluxo(page);
  } finally {
    await contexto.close();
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
