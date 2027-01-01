import { expect, test, type Page } from "@playwright/test";
import { abrirContexto, carregarTela, conferirAxe, LARGURAS, TEMAS } from "./support/axe";
import { LARGURAS_DA_PASSADA, medirTela } from "./support/medidas-de-tela";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Remoção de estabelecimento NÃO reivindicado (G4) no app de verdade, como
 * visitante (sem conta):
 *   1. /reivindicar e /remover de um perfil da vitrine, nos dois temas, em 390 e
 *      1280 px, com axe (WCAG 2.2 AA): o link "Remover este estabelecimento" na
 *      reivindicação e o prazo "em até 15 dias" antes de enviar;
 *   2. a remoção de ponta a ponta no celular: da reivindicação ao pedido, a
 *      confirmação (com axe) e o perfil fora das duas páginas;
 *   3. o mesmo prazo escrito na Política de Privacidade.
 *
 * Fixture: tests/e2e/fixtures/remocao-do-catalogo.sql (dois perfis fictícios só
 * com nome, endereço comercial e ramo; o token da execução vai no nome). Executor:
 * scripts/e2e/remocao-catalogo-banco-local.sh, que confere no banco o pedido
 * gravado (só o do perfil removido, sem contato) e apaga tudo pelos IDs no fim.
 * O caso "registrado" (perfil reivindicado entre abrir e enviar) fica no teste de
 * DOM (tests/dom/remover-estabelecimento.test.tsx).
 */

// só pelo executor (que aplica a fixture e confere o banco) e só no projeto
// desktop: o spec monta o 390 e o 1280 sozinho. Pular não vira falso verde: sem
// o pedido gravado, a conferência do executor reprova
test.skip(
  !process.env.E2E_REMOCAO_TOKEN,
  "roda só por scripts/e2e/remocao-catalogo-banco-local.sh",
);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "o spec cobre o 390 sozinho");
});
test.describe.configure({ mode: "serial", timeout: 120_000 });

const TOKEN = process.env.E2E_REMOCAO_TOKEN ?? "";
// decisão do orquestrador (2026-12-15): o prazo que a tela e a Política prometem
const PRAZO = /responde em até 15 dias\./;
const VITRINE = { slug: "e2e-remocao-vitrine", nome: `Prova Vitrine ${TOKEN}` };
const REMOVER = { slug: "e2e-remocao-remover", nome: `Prova Remover ${TOKEN}` };

/**
 * R086: /reivindicar, /remover e /contato?loja= abrem a partir da página da loja e são vitrine isolada. Nenhum link do
 * diretório (busca, outras lojas, páginas do Brizu fora as legais) e o cabeçalho é o da loja.
 */
async function conferirVitrine(page: Page, nome: string) {
  await expect(page.getByRole("banner")).toContainText(nome);
  const hrefs = await page
    .locator("a[href]")
    .evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
  const doDiretorio = hrefs.filter((h) =>
    /sou-cliente|buscar|saloes|^\/$|^\/(planos|funcionalidades|blog|contato)\b/.test(h),
  );
  expect(doDiretorio, "links do diretório na vitrine").toEqual([]);
}

test.beforeAll(() => {
  assertMutableE2ETarget("catálogo: remover estabelecimento não reivindicado");
  if (!/^[0-9a-f]{12}$/.test(requireE2EEnv("E2E_REMOCAO_TOKEN")))
    throw new Error("[e2e-safety] E2E_REMOCAO_TOKEN inválido");
});

for (const l of LARGURAS_DA_PASSADA)
  for (const tema of TEMAS) {
    test(`reivindicar e remover (vitrine): ${l.nome}, ${tema}`, async ({ browser }) => {
      const ctx = await abrirContexto(browser, l, tema);
      const page = await ctx.newPage();
      try {
        await carregarTela(
          page,
          `/reivindicar/${VITRINE.slug}`,
          new RegExp(`^Reivindicar ${VITRINE.nome}$`),
          tema,
        );
        await expect(
          page.getByRole("link", { name: "Remover este estabelecimento" }),
        ).toHaveAttribute("href", `/remover/${VITRINE.slug}`);
        await conferirVitrine(page, VITRINE.nome);
        await conferirAxe(page, `reivindicar ${l.nome} ${tema}`);
        expect(await medirTela(page, l.celular), "reivindicar: medidas").toEqual({
          estouro: null,
          foraDaTela: [],
          alvosPequenos: [],
        });

        await carregarTela(
          page,
          `/remover/${VITRINE.slug}`,
          new RegExp(`^Remover ${VITRINE.nome}$`),
          tema,
        );
        await expect(page.getByText(PRAZO)).toBeVisible();
        // o formulário só libera quando a página assume; no servidor de desenvolvimento isso às vezes
        // passa dos 5 s padrão
        await expect(page.getByRole("button", { name: "Remover da vitrine" })).toBeEnabled({
          timeout: 20_000,
        });
        await conferirVitrine(page, VITRINE.nome);
        await conferirAxe(page, `remover ${l.nome} ${tema}`);
        expect(await medirTela(page, l.celular), "remover: medidas").toEqual({
          estouro: null,
          foraDaTela: [],
          alvosPequenos: [],
        });

        // 1.206: denunciar o perfil, também vitrine isolada (o envio fica no teste de DOM e no do servidor)
        await carregarTela(
          page,
          `/${VITRINE.slug}/denunciar`,
          new RegExp(`^Denunciar ${VITRINE.nome}$`),
          tema,
        );
        await expect(page.getByRole("button", { name: "Enviar denúncia" })).toBeEnabled({
          timeout: 20_000,
        });
        await conferirVitrine(page, VITRINE.nome);
        await conferirAxe(page, `denunciar ${l.nome} ${tema}`);
        expect(await medirTela(page, l.celular), "denunciar: medidas").toEqual({
          estouro: null,
          foraDaTela: [],
          alvosPequenos: [],
        });

        // o "Solicitar correção ou remoção" da página da loja abre o /contato com ?loja=
        await carregarTela(
          page,
          `/contato?loja=${VITRINE.slug}`,
          /^Estamos aqui para ajudar seu negócio\.$/,
          tema,
        );
        await conferirVitrine(page, VITRINE.nome);
        await conferirAxe(page, `contato da loja ${l.nome} ${tema}`);
        expect(await medirTela(page, l.celular), "contato da loja: medidas").toEqual({
          estouro: null,
          foraDaTela: [],
          alvosPequenos: [],
        });
      } finally {
        await ctx.close();
      }
    });
  }

test("a remoção de ponta a ponta no celular, e o perfil some", async ({ browser }) => {
  const celular = LARGURAS.find((l) => l.celular)!;
  const ctx = await abrirContexto(browser, celular, "light");
  const page = await ctx.newPage();
  try {
    await carregarTela(
      page,
      `/reivindicar/${REMOVER.slug}`,
      new RegExp(`^Reivindicar ${REMOVER.nome}$`),
      "light",
    );
    await page.getByRole("link", { name: "Remover este estabelecimento" }).click();
    await expect(page).toHaveURL(new RegExp(`/remover/${REMOVER.slug}$`));
    await expect(
      page.getByRole("heading", { level: 1, name: `Remover ${REMOVER.nome}` }),
    ).toBeVisible();
    await expect(page.getByText(PRAZO)).toBeVisible();

    // sem contato: o pedido não guarda dado pessoal (o executor confere no banco)
    await page.getByLabel(/Motivo/).fill("Teste e2e: não quero aparecer.");
    await page.getByRole("button", { name: "Remover da vitrine" }).click();
    // o aviso "sem conexão" do PWA também é um status (vazio): a confirmação é o do texto
    await expect(page.getByRole("status").filter({ hasText: "Pronto." })).toHaveText(
      `Pronto. ${REMOVER.nome} saiu da vitrine do Brizu.`,
    );
    await conferirAxe(page, "remover confirmacao celular light");

    // saiu na hora: nem a remoção nem a reivindicação acham mais o perfil
    const remover = await page.goto(`/remover/${REMOVER.slug}`);
    expect(remover?.status()).toBe(404);
    await expect(
      page.getByRole("heading", { level: 1, name: "Estabelecimento não encontrado" }),
    ).toBeVisible();
    const reivindicar = await page.goto(`/reivindicar/${REMOVER.slug}`);
    expect(reivindicar?.status()).toBe(404);

    // o outro perfil da fixture continua na vitrine
    await carregarTela(
      page,
      `/remover/${VITRINE.slug}`,
      new RegExp(`^Remover ${VITRINE.nome}$`),
      "light",
    );
  } finally {
    await ctx.close();
  }
});

test("a Política de Privacidade escreve o mesmo prazo", async ({ page }) => {
  await page.goto("/politica");
  await expect(
    page.getByText(/Remover este estabelecimento/).filter({ hasText: PRAZO }),
  ).toBeVisible();
});
