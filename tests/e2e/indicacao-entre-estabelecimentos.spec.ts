import { test, expect, type Browser, type Page } from "@playwright/test";
import { conferirAxe, TEMAS, type Tema } from "./support/axe";
import { vigiarScriptsBloqueados } from "./support/csp";
import { enviarEApagarSenha, preencherSemRastro } from "./support/equipe-de-teste";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Uma dona indica, a outra chega pelo link (20261124003760), do cadastro ao que cada uma vê depois. Tudo pelo site: as duas
 * contas e os dois estabelecimentos nascem aqui, como em onboarding.spec.ts.
 *
 * Fora do CI: o cadastro precisa de um Auth que aceite conta nova já confirmada. Para rodar, sempre em banco descartável (as
 * duas contas e os dois estabelecimentos ficam nele):
 *   1. o Auth com GOTRUE_DISABLE_SIGNUP=false e GOTRUE_MAILER_AUTOCONFIRM=true;
 *   2. o app de produção (npm run build:container) no ar com TURNSTILE_DESLIGADO=1, apontado para esse banco;
 *   3. E2E_BASE_URL e E2E_SUPABASE_URL (os dois em 127.0.0.1), E2E_MUTATION_TARGET=local, E2E_SUPABASE_PROJECT_REF=local e
 *      E2E_NEW_USER_PASSWORD (uma senha sorteada na hora, nunca escrita em arquivo);
 *   4. npx playwright test tests/e2e/indicacao-entre-estabelecimentos.spec.ts --project=desktop-chromium
 *
 * Sem trace: o cadastro digita a senha no próprio formulário.
 */
test.use({ trace: "off" });
test.setTimeout(240_000);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "um fluxo só, no desktop");
});

// a resposta do banco, com a máquina cheia, passa dos 5 s do padrão
const ESPERA = { timeout: 30_000 };
const TAMANHOS = [
  { width: 390, height: 844 },
  { width: 1280, height: 900 },
];

/** Cria a conta em /login e o estabelecimento em /comecar; devolve a página já no assistente. */
async function chegar(browser: Browser, entrada: string, nome: string, aoCriar?: PassoAntes) {
  const marca = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const contexto = await browser.newContext();
  await vigiarScriptsBloqueados(contexto);
  const page = await contexto.newPage();
  await page.goto(entrada);
  await page
    .getByLabel(/e-?mail/i)
    .first()
    .fill(`indica-${marca}@dz23.test`);
  await preencherSemRastro(
    page.getByLabel(/senha/i).first(),
    requireE2EEnv("E2E_NEW_USER_PASSWORD"),
  );
  await enviarEApagarSenha(
    page,
    () => page.getByRole("button", { name: /criar conta/i }).click(),
    /\/auth\/v1\/signup/,
  );
  await expect(page).toHaveURL(/\/comecar/, { timeout: 30_000 });
  await page
    .getByTestId("comecar-ramos")
    .getByRole("checkbox", { name: /^barbearia/i })
    .check();
  await page.getByTestId("comecar-nome").fill(nome);
  await page.getByTestId("comecar-slug").fill(`indica-${marca}`);
  await aoCriar?.(page);
  await page.getByTestId("comecar-criar").click();
  await page.getByRole("button", { name: "Pular", exact: true }).click({ timeout: 40_000 });
  await expect(page).toHaveURL(/\/configurar/, { timeout: 40_000 });
  return page;
}
type PassoAntes = (page: Page) => Promise<void>;

async function abrirCartao(page: Page) {
  await page.goto("/admin/configuracoes");
  const cartao = page.getByTestId("indicar-estabelecimento");
  await expect(cartao.getByRole("heading", { name: "Indique um estabelecimento" })).toBeVisible(
    ESPERA,
  );
  return cartao;
}

/** Troca o tema na página aberta, sem recarregar: o formulário preenchido se perderia. */
async function vestir(page: Page, tema: Tema) {
  await page.addStyleTag({
    content: "*,*::before,*::after{transition:none!important;animation:none!important}",
  });
  const claridade = await page.evaluate((t) => {
    const raiz = document.documentElement;
    raiz.classList.remove("light", "dark");
    raiz.classList.add(t);
    raiz.dataset.theme = t;
    const tela = document.createElement("canvas").getContext("2d")!;
    tela.fillStyle = getComputedStyle(document.body).backgroundColor;
    tela.fillRect(0, 0, 1, 1);
    return Math.max(...tela.getImageData(0, 0, 1, 1).data.slice(0, 3));
  }, tema);
  // sem falso verde: o fundo tem de ser mesmo o do tema pedido
  expect(claridade > 128, `fundo no tema ${tema}: ${claridade}`).toBe(tema === "light");
}

/** Nada passa da largura da tela, e o axe não acusa nada, no claro e no escuro, no celular e no computador. */
async function conferirTela(page: Page, nome: string) {
  for (const tamanho of TAMANHOS) {
    await page.setViewportSize(tamanho);
    for (const tema of TEMAS) {
      await vestir(page, tema);
      const sobra = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(sobra, `${nome} em ${tamanho.width} ${tema}`).toBeLessThanOrEqual(0);
      await conferirAxe(page, `${nome} ${tamanho.width} ${tema}`);
    }
  }
}

test("a dona indica, a dona nova chega pelo link, e cada uma vê só o que lhe cabe", async ({
  browser,
}) => {
  assertMutableE2ETarget("indicação entre estabelecimentos");

  const antiga = await chegar(browser, "/login?cadastro=1&redirect=%2Fcomecar", "Studio Indicador");
  const cartao = await abrirCartao(antiga);
  await expect(cartao.getByText("Ninguém começou pelo seu link ainda.")).toBeVisible(ESPERA);
  await cartao.getByRole("button", { name: "Criar meu link" }).click();
  const link = new URL(await cartao.getByLabel("Seu link de indicação").inputValue());
  const codigo = new URLSearchParams(link.searchParams.get("redirect")?.split("?")[1]).get(
    "indicacao",
  );
  expect(codigo).toMatch(/^[B-DF-HJ-NP-TV-XZ]{8}$/);

  // o próprio código não vale, e a tela não diz por quê
  const campo = cartao.getByLabel("Alguém indicou você? Digite o código");
  await campo.fill(codigo!);
  await cartao.getByRole("button", { name: "Registrar" }).click();
  await expect(
    antiga.getByText("Este código não vale para o seu estabelecimento. Confira com quem indicou."),
  ).toBeVisible(ESPERA);

  // pelo caminho do link, sem o domínio público
  const nova = await chegar(browser, link.pathname + link.search, "Studio Indicado", async (p) => {
    const doLink = p.getByLabel("Código de quem indicou (opcional)");
    await expect(doLink).toHaveValue(codigo!, ESPERA);
    await expect(
      p.getByText(/Quem indicou vai ver o nome do seu estabelecimento e a data/),
    ).toBeVisible(ESPERA);
    await conferirTela(p, "criar com indicação");
  });
  const daNova = await abrirCartao(nova);
  await expect(daNova.getByText("Quem indicou você: Studio Indicador")).toBeVisible(ESPERA);
  await conferirTela(nova, "configurações do indicado");

  const visto = await abrirCartao(antiga);
  await expect(visto.getByText("Começaram pela sua indicação: 1")).toBeVisible(ESPERA);
  await expect(visto.getByRole("listitem")).toContainText("Studio Indicado", ESPERA);
  await expect(visto).not.toContainText(/recompensa|assin|R\$/i);
  await conferirTela(antiga, "configurações de quem indicou");

  await daNova.getByRole("button", { name: "Tirar a indicação" }).click();
  const pergunta = nova.getByRole("alertdialog", {
    name: "Tirar a indicação de Studio Indicador?",
  });
  await expect(pergunta).toContainText("registrar de novo nos primeiros 7 dias", ESPERA);
  await pergunta.getByRole("button", { name: "Tirar", exact: true }).click();
  await expect(nova.getByText("Indicação retirada.")).toBeVisible(ESPERA);
  await expect(daNova.getByLabel("Alguém indicou você? Digite o código")).toBeVisible(ESPERA);
  await expect(
    (await abrirCartao(antiga)).getByText("Ninguém começou pelo seu link ainda."),
  ).toBeVisible(ESPERA);
});
