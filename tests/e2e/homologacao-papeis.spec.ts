import { appendFileSync } from "node:fs";
import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";

import {
  abrirContexto,
  carregarTela,
  LARGURAS,
  TEMAS,
  type Largura,
  type Tema,
} from "./support/axe";
import { capturar, CHROMIUM_EM_PORTUGUES } from "./support/capturas";
import { sessaoAoAbrir } from "./support/equipe-de-teste";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * PH-10 (papéis): as telas que só outro papel vê, nas duas visões, sem login de
 * pessoa real. Cada tela no estado VAZIO e COM DADO, em 390 e 1280 nos dois temas:
 *   - a "Minha agenda" do profissional (a Paula Exemplo da loja vazia, sem
 *     atendimento; o Rafael Exemplo da 15a, com a agenda de hoje e dos próximos dias);
 *   - as Comandas da dona (a loja vazia, sem nenhuma; a 15a, com uma comanda aberta
 *     selecionada, os itens à vista);
 *   - o checkout do plano (uma conta sem empresa, o aviso de que precisa de uma; a
 *     dona da 15a, o plano pronto para pagar), SEM clicar em pagar: a chamada do
 *     pagamento e qualquer endereço da Stripe são barrados e reprovam o teste;
 *   - a área do cliente: Início, Perfil, Fidelidade e Histórico (uma conta sem
 *     cadastro em loja nenhuma; o cliente 07 da 15a, com agendamentos futuros e
 *     passados, a conta de fidelidade e uma recompensa da loja).
 * Os dados vêm de tests/e2e/fixtures/homologacao-papeis.sql (as contas e a comanda),
 * sobre as lojas da 15a e da D8. Antes de capturar, cada estado confere o que o
 * define (o texto do vazio, ou uma linha da fixture) e que nenhuma imagem de fora do
 * app está na tela. A captura em si é a comum, tests/e2e/support/capturas.ts.
 * Executor: scripts/e2e/homologacao-capturas-banco-local.sh (depois do spec da D8).
 */

const LOJA_15A = "e5c00000-0000-4000-8000-0000000000a0";
const LOJA_VAZIA = "e5d00000-0000-4000-8000-0000000000a0";
const TOKEN = process.env.E2E_HOMOLOG_TOKEN ?? "";

// 14 estados por variação, telas leves: teto de 5 min por variação (4 × 5 = 20 min,
// somados aos 64 da 15a e da D8 no passo do workflow)
test.describe.configure({ mode: "serial", timeout: 300_000 });
// campos de data e hora em dd/mm/aaaa e 24 h, como o usuário vê (PH-16)
test.use(CHROMIUM_EM_PORTUGUES);
// nenhuma ação espera sem fim: um elemento que não aparece reprova em 1 min apontando
// o localizador, em vez de consumir o teto da variação (o padrão do Playwright é 0)
test.use({ actionTimeout: 60_000 });

/** Nenhuma imagem de fora do app à vista (fotos só sairiam de URL externa). */
async function semImagemDeFora(page: Page, rotulo: string) {
  const deFora = await page.evaluate(() =>
    Array.from(document.images)
      .filter((img) => img.getClientRects().length > 0)
      .map((img) => new URL(img.currentSrc || img.src, location.href))
      .filter((u) => u.origin !== location.origin && u.protocol !== "data:")
      .map((u) => u.origin),
  );
  expect(deFora, `${rotulo}: imagem de fora do app na tela`).toEqual([]);
}

/** A captura comum, depois de conferir que não há imagem de fora. */
async function capturarPH10(
  page: Page,
  l: Largura,
  tema: Tema,
  tela: string,
  estado: string,
  alvo?: Locator,
) {
  await semImagemDeFora(page, `${tela}/${estado} ${l.nome} ${tema}`);
  await capturar(page, l, tema, tela, estado, alvo);
}

/** O que está à vista com este texto (no celular há versões escondidas). */
function visivel(page: Page, texto: string | RegExp): Locator {
  return page.getByText(texto).filter({ visible: true }).first();
}

/**
 * Barra, no contexto inteiro, o pagamento: a chamada que cria o Checkout da Stripe
 * (a server function com plano, ciclo e loja no corpo) e qualquer endereço da
 * Stripe. Cada tentativa é abortada e anotada; o teste confere no fim que a lista
 * ficou vazia (nenhum clique em pagar, nenhum script da Stripe).
 */
async function barrarPagamento(ctx: BrowserContext): Promise<string[]> {
  const tentativas: string[] = [];
  const ehPagamento = (r: Request) => {
    const url = new URL(r.url());
    if (/(^|\.)stripe\.(com|network)$/.test(url.hostname)) return true;
    if (!url.pathname.startsWith("/_serverFn/")) return false;
    const corpo = r.postData() ?? "";
    return corpo.includes("shop_id") && corpo.includes("cycle");
  };
  await ctx.route("**/*", async (route) => {
    if (ehPagamento(route.request())) {
      tentativas.push(new URL(route.request().url()).host);
      await route.abort("blockedbyclient");
      return;
    }
    await route.fallback();
  });
  return tentativas;
}

for (const tema of TEMAS)
  for (const l of LARGURAS)
    test(`PH-10: papéis vazios e com dado, ${l.nome}, ${tema}`, async ({ browser }) => {
      assertMutableE2ETarget("capturas do PH-10");
      requireE2EEnv("E2E_HOMOLOG_TOKEN");
      const senha = requireE2EEnv("E2E_HOMOLOG_SENHA_PH10");

      // 1. o profissional da loja vazia: a agenda sem atendimento
      const profVazio = await abrirContexto(browser, l, tema);
      try {
        await sessaoAoAbrir(
          profVazio,
          "e2e-homolog-prof-vazia@example.test",
          senha,
          `professional:professional:${LOJA_VAZIA}`,
        );
        const page = await profVazio.newPage();
        await carregarTela(page, "/professional/agenda", /^Minha agenda$/, tema);
        await expect(visivel(page, "Sem atendimentos agendados.")).toBeVisible({
          timeout: 30_000,
        });
        await capturarPH10(page, l, tema, "profissional-agenda", "vazio");
      } finally {
        await profVazio.close();
      }

      // 2. o profissional da 15a: a agenda do Rafael Exemplo
      const prof15a = await abrirContexto(browser, l, tema);
      try {
        await sessaoAoAbrir(
          prof15a,
          "e2e-homolog-prof@example.test",
          senha,
          `professional:professional:${LOJA_15A}`,
        );
        const page = await prof15a.newPage();
        await carregarTela(page, "/professional/agenda", /^Minha agenda$/, tema);
        // o cliente 07 tem horário com o Rafael amanhã e depois (fixture da 15a)
        await expect(visivel(page, /Gabi Exemplo • Corte Exemplo/)).toBeVisible({
          timeout: 30_000,
        });
        await expect(visivel(page, "Sem atendimentos agendados.")).toHaveCount(0);
        await capturarPH10(page, l, tema, "profissional-agenda", "com-dado");
      } finally {
        await prof15a.close();
      }

      // 3. a dona da loja vazia: nenhuma comanda
      const donaVazia = await abrirContexto(browser, l, tema);
      try {
        await sessaoAoAbrir(
          donaVazia,
          "e2e-homolog-vazia@example.test",
          requireE2EEnv("E2E_HOMOLOG_SENHA_D8"),
          `admin:owner:${LOJA_VAZIA}`,
        );
        const page = await donaVazia.newPage();
        await carregarTela(page, "/admin/comandas", /Comandas/, tema);
        await expect(visivel(page, "Nenhuma comanda aberta.")).toBeVisible({ timeout: 30_000 });
        await capturarPH10(page, l, tema, "comandas", "vazio");
      } finally {
        await donaVazia.close();
      }

      // 4. a dona da 15a: a comanda aberta (selecionar só mostra; nada é gravado) e o
      // checkout do plano pronto para pagar, sem pagar
      const dona15a = await abrirContexto(browser, l, tema);
      try {
        const pagamentos = await barrarPagamento(dona15a);
        await sessaoAoAbrir(
          dona15a,
          "e2e-homolog-dona@exemplo.test",
          requireE2EEnv("E2E_HOMOLOG_SENHA"),
          `admin:owner:${LOJA_15A}`,
        );
        const page = await dona15a.newPage();
        await carregarTela(page, "/admin/comandas", /Comandas/, tema);
        // o app lê ESTE banco, sem o token na tela (o nome da loja da 15a é limpo): a
        // sessão acima saiu do login com a senha sorteada DESTA execução e vai ao
        // localStorage com a chave da URL do E2E_SUPABASE_URL; a comanda #e5d00000
        // abaixo só existe no banco semeado agora
        await page.getByRole("button", { name: /#e5d00000/ }).click();
        await expect(visivel(page, "Pomada Exemplo")).toBeVisible({ timeout: 30_000 });
        await expect(visivel(page, "Corte Exemplo")).toBeVisible();
        await capturarPH10(page, l, tema, "comandas", "com-dado");

        await carregarTela(page, "/checkout", /^Assinar /, tema);
        await expect(page.getByRole("button", { name: "Pagar com cartão ou Pix" })).toBeEnabled({
          timeout: 30_000,
        });
        await expect(visivel(page, "Você precisa ter uma empresa cadastrada")).toHaveCount(0);
        await capturarPH10(page, l, tema, "checkout", "com-dado");
        expect(pagamentos, "o checkout tentou falar com a Stripe").toEqual([]);
      } finally {
        await dona15a.close();
      }

      // 5. uma conta sem cadastro em loja nenhuma: o checkout sem empresa e a área do
      // cliente vazia
      const clienteVazio = await abrirContexto(browser, l, tema);
      try {
        const pagamentos = await barrarPagamento(clienteVazio);
        await sessaoAoAbrir(
          clienteVazio,
          "e2e-homolog-cliente-vazio@example.test",
          senha,
          "customer:customer:-",
        );
        const page = await clienteVazio.newPage();
        await carregarTela(page, "/checkout", /^Assinar /, tema);
        await expect(
          visivel(page, "Você precisa ter uma empresa cadastrada antes de assinar."),
        ).toBeVisible({ timeout: 30_000 });
        await expect(page.getByRole("button", { name: "Pagar com cartão ou Pix" })).toBeDisabled();
        await capturarPH10(page, l, tema, "checkout", "vazio");
        expect(pagamentos, "o checkout tentou falar com a Stripe").toEqual([]);

        await carregarTela(page, "/app", /^Próximos agendamentos$/, tema);
        await expect(visivel(page, "Você não tem agendamentos futuros.")).toBeVisible({
          timeout: 30_000,
        });
        await capturarPH10(page, l, tema, "cliente-inicio", "vazio");

        await carregarTela(page, "/app/perfil", /^Perfil$/, tema);
        await expect(
          visivel(page, "Nenhum cadastro de cliente vinculado à sua conta ainda."),
        ).toBeVisible({ timeout: 30_000 });
        await capturarPH10(page, l, tema, "cliente-perfil", "vazio");

        await carregarTela(page, "/app/fidelidade", /^Fidelidade$/, tema);
        await expect(
          visivel(page, "Você ainda não faz parte de nenhum clube de fidelidade."),
        ).toBeVisible({ timeout: 30_000 });
        await capturarPH10(page, l, tema, "cliente-fidelidade", "vazio");

        await carregarTela(page, "/app/historico", /^Histórico$/, tema);
        await expect(visivel(page, "Sem histórico ainda.")).toBeVisible({ timeout: 30_000 });
        await capturarPH10(page, l, tema, "cliente-historico", "vazio");
      } finally {
        await clienteVazio.close();
      }

      // 6. o cliente 07 da 15a: a área do cliente com dado
      const cliente15a = await abrirContexto(browser, l, tema);
      try {
        await sessaoAoAbrir(
          cliente15a,
          "e2e-homolog-cliente@example.test",
          senha,
          `customer:customer:${LOJA_15A}`,
        );
        const page = await cliente15a.newPage();
        await carregarTela(page, "/app", /^Próximos agendamentos$/, tema);
        await expect(visivel(page, /Corte Exemplo/)).toBeVisible({ timeout: 30_000 });
        await expect(visivel(page, "Você não tem agendamentos futuros.")).toHaveCount(0);
        await capturarPH10(page, l, tema, "cliente-inicio", "com-dado");

        await carregarTela(page, "/app/perfil", /^Perfil$/, tema);
        await expect(page.getByLabel("Nome", { exact: true })).toHaveValue("Gabi Exemplo", {
          timeout: 30_000,
        });
        await capturarPH10(page, l, tema, "cliente-perfil", "com-dado");

        await carregarTela(page, "/app/fidelidade", /Fidelidade/, tema);
        await expect(visivel(page, /Barba Exemplo grátis/)).toBeVisible({ timeout: 30_000 });
        await expect(visivel(page, /Você possui \d+ pontos/)).toBeVisible();
        await capturarPH10(page, l, tema, "cliente-fidelidade", "com-dado");

        await carregarTela(page, "/app/historico", /^Histórico$/, tema);
        await expect(visivel(page, /Corte Exemplo/)).toBeVisible({ timeout: 30_000 });
        await expect(visivel(page, "Sem histórico ainda.")).toHaveCount(0);
        await capturarPH10(page, l, tema, "cliente-historico", "com-dado");
      } finally {
        await cliente15a.close();
      }

      // a variação chegou ao fim: só agora a marca (spec pulado não vira verde)
      appendFileSync(requireE2EEnv("E2E_HOMOLOG_MARCA_PH10"), `${l.width}-${tema}:${TOKEN}\n`);
    });
