/**
 * Acessibilidade da área da PLATAFORMA (/platform, só super_admin): entrada pelo
 * segundo fator, "Pular para o conteúdo" e axe WCAG 2.2 AA em todas as telas, nos
 * dois temas, no desktop e no celular.
 *
 * Roda por scripts/e2e/plataforma-banco-local.sh, que cria um super_admin SÓ DE
 * TESTE com um fator TOTP de teste no banco local (nunca uma conta real) e o
 * remove no fim. O código de 6 dígitos é calculado aqui, como um aplicativo
 * autenticador faria (tests/e2e/support/totp.ts).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import {
  abrirContexto,
  conferirAxe,
  LARGURAS,
  TEMAS,
  type Largura,
  type Tema,
} from "./support/axe";
import { focoEncoberto } from "./support/foco";
import { LARGURAS_DA_PASSADA, medirTela } from "./support/medidas-de-tela";
import { esperarSemBotao } from "./support/botao-de-suporte";
import { injetarSessao } from "./support/equipe-de-teste";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { codigoTotp, msAteTrocar } from "./support/totp";

type Estado = Awaited<ReturnType<BrowserContext["storageState"]>>;

/** As telas do menu da plataforma (src/routes/_authenticated/platform.tsx). */
// /platform/entrar-na-conta e /platform/ficha-do-estabelecimento abrem sem nada escolhido: mostram o aviso de onde começar
const TELAS = [
  "/platform",
  "/platform/analytics",
  "/platform/barbershops",
  "/platform/create-shop",
  "/platform/imports",
  "/platform/activations",
  "/platform/users",
  "/platform/entrar-na-conta",
  "/platform/ficha-do-estabelecimento",
  "/platform/exclusoes",
  "/platform/pedidos-lgpd",
  "/platform/denuncias",
  "/platform/destaques",
  "/platform/remocoes-do-catalogo",
  "/platform/comunicados",
  "/platform/billing",
  "/platform/contestacoes",
  "/platform/licenses",
  "/platform/custos",
  "/platform/recovery",
  "/platform/resgates",
  "/platform/termos",
  "/platform/sofia",
  "/platform/sofia-qualidade",
  "/platform/sofia-recomendacoes",
  "/platform/whatsapp",
  "/platform/customer-success",
  "/platform/security",
  "/platform/notifications",
  "/platform/health",
  "/platform/errors",
] as const;

/** Telas medidas também no celular (a 390 px o menu vira uma linha com rolagem). */
const TELAS_NO_CELULAR = ["/platform", "/platform/users", "/platform/security"] as const;

// serial NÃO serve aqui: uma tela com defeito reinicia o processo e as seguintes seriam puladas.
// A sessão com o segundo fator vai para um arquivo (apagado pelo executor no fim).
test.describe.configure({ timeout: 240_000 });

// o executor dá uma pasta própria (E2E_PLATAFORMA_SESSAO); sem ele, uma pasta ignorada pelo Git
const ARQUIVO_DA_SESSAO =
  process.env.E2E_PLATAFORMA_SESSAO ?? "test-results/plataforma/sessao.json";

function guardarSessao(estado: Estado) {
  mkdirSync(dirname(ARQUIVO_DA_SESSAO), { recursive: true });
  writeFileSync(ARQUIVO_DA_SESSAO, JSON.stringify(estado));
}

function sessaoComSegundoFator(): Estado {
  try {
    return JSON.parse(readFileSync(ARQUIVO_DA_SESSAO, "utf8")) as Estado;
  } catch {
    throw new Error(
      "falta a sessão com o segundo fator: o teste de entrada (o primeiro do arquivo) tem de passar antes",
    );
  }
}

/** Sessão da conta de teste (primeiro fator) injetada como o supabase-js a guarda. */
async function entrarSemSegundoFator(page: Page) {
  await injetarSessao(
    page,
    requireE2EEnv("E2E_PLATAFORMA_EMAIL"),
    requireE2EEnv("E2E_PLATAFORMA_SENHA"),
  );
}

/** Espera o código atual valer por tempo suficiente para o envio. */
async function codigoDeAgora(page: Page) {
  const segredo = requireE2EEnv("E2E_PLATAFORMA_TOTP");
  if (msAteTrocar() < 5_000) await page.waitForTimeout(msAteTrocar() + 500);
  return codigoTotp(segredo);
}

const principal = (page: Page) => page.getByRole("main");

async function abrirTela(page: Page, caminho: string, tema: Tema) {
  await page.goto(caminho, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("navigation", { name: "Navegação de Brizu" })).toBeVisible({
    timeout: 90_000,
  });
  expect(new URL(page.url()).pathname).toBe(caminho);
  await expect(page.locator("html")).toHaveAttribute("data-theme", tema);
  // carregamento da tela: nada de indicador girando nem esqueleto
  await expect(principal(page).locator(".animate-spin, .animate-pulse")).toHaveCount(0, {
    timeout: 60_000,
  });
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  await page.addStyleTag({
    content: "*,*::before,*::after{transition:none!important;animation:none!important}",
  });
  // o botão de suporte (WhatsApp) não existe na plataforma: espera mais que os 3 s em que entraria
  if (caminho === "/platform") await esperarSemBotao(page);
}

test("entrada: sem o código a plataforma não abre; com ele, abre; axe na tela do código", async ({
  browser,
}) => {
  assertMutableE2ETarget("entrada do super_admin de teste na plataforma");
  const ctx = await abrirContexto(browser, LARGURAS[1], "light");
  const page = await ctx.newPage();
  await entrarSemSegundoFator(page);
  await page.goto("/platform", { timeout: 120_000 });

  // primeiro fator só: o menu e as telas NÃO renderizam, só o pedido do código
  await expect(page.getByRole("heading", { level: 1, name: "Confirme que é você" })).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByRole("navigation", { name: "Navegação de Brizu" })).toHaveCount(0);
  await expect(page.getByLabel("Código", { exact: true })).toBeFocused();
  await conferirAxe(page, "plataforma: código de verificação");

  // código errado (o de agora com o último dígito trocado): recusado, a tela continua
  const certo = await codigoDeAgora(page);
  const errado = certo.slice(0, 5) + String((Number(certo[5]) + 1) % 10);
  await page.getByLabel("Código", { exact: true }).fill(errado);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/auth\/segundo-fator/);
  await expect(page.getByRole("navigation", { name: "Navegação de Brizu" })).toHaveCount(0);

  // código certo: libera
  await page.getByLabel("Código", { exact: true }).fill(await codigoDeAgora(page));
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Navegação de Brizu" }))
    .toBeVisible({ timeout: 60_000 })
    .catch(async (erro: Error) => {
      // o motivo mais provável fica na frase da tela (TOTP desligado no Auth, código recusado)
      const avisos = await page.getByRole("alert").allInnerTexts();
      throw new Error(
        `a plataforma não abriu depois do código; avisos na tela: ${avisos.join(" | ") || "nenhum"}\n${erro.message}`,
      );
    });
  guardarSessao(await ctx.storageState());
  await ctx.close();
});

test("teclado: o primeiro Tab é 'Pular para o conteúdo' e leva o foco ao conteúdo", async ({
  browser,
}) => {
  const ctx = await abrirContexto(browser, LARGURAS[1], "light", {
    storageState: sessaoComSegundoFator(),
  });
  const page = await ctx.newPage();
  await abrirTela(page, "/platform", "light");

  await page.keyboard.press("Tab");
  const pular = page.getByRole("link", { name: "Pular para o conteúdo" });
  await expect(pular).toBeFocused();
  await expect(pular).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(principal(page)).toBeFocused();
  // o Tab seguinte entra no conteúdo, não volta ao menu
  await page.keyboard.press("Tab");
  const dentro = await page.evaluate(
    () => document.getElementById("conteudo")?.contains(document.activeElement) ?? false,
  );
  expect(dentro, "o Tab depois de pular tem de ficar dentro do conteúdo").toBe(true);

  // o link de pular só vale enquanto tem o foco: depois de ativado, o foco está no conteúdo
  await expect(pular).not.toBeFocused();
  await ctx.close();
});

for (const tema of TEMAS) {
  const larguras: Array<{ l: Largura; telas: readonly string[] }> = [
    { l: LARGURAS[1], telas: TELAS },
    { l: LARGURAS[0], telas: TELAS_NO_CELULAR },
  ];
  for (const { l, telas } of larguras) {
    test.describe(`axe da plataforma: ${tema}, ${l.nome}`, () => {
      let ctx: BrowserContext;
      let page: Page;
      test.beforeAll(async ({ browser }) => {
        ctx = await abrirContexto(browser, l, tema, { storageState: sessaoComSegundoFator() });
        page = await ctx.newPage();
      });
      test.afterAll(async () => {
        await ctx?.close();
      });

      for (const caminho of telas) {
        test(caminho, async () => {
          await abrirTela(page, caminho, tema);
          // toda tela começa por um título nível 1 (quem usa leitor de tela navega por ele)
          await expect(principal(page).getByRole("heading", { level: 1 }).first()).toBeAttached();
          await conferirAxe(page, `plataforma ${caminho} ${tema} ${l.nome}`);
        });
      }
    });
  }
}

// /admin/blog é do painel da loja, mas só o super_admin abre (PLATFORM_ONLY_PATHS em rbac-matrix.ts): qualquer
// outro papel volta para /admin. Por isso o axe dele vive aqui, com a sessão que já passou pelo segundo fator.
for (const tema of TEMAS)
  test(`axe do /admin/blog (só super_admin): ${tema}, desktop 1280`, async ({ browser }) => {
    const ctx = await abrirContexto(browser, LARGURAS[1], tema, {
      storageState: sessaoComSegundoFator(),
    });
    const page = await ctx.newPage();
    try {
      await page.goto("/admin/blog", { waitUntil: "domcontentloaded", timeout: 120_000 });
      // não foi mandado para outra tela (o papel abre a rota) e o título é o do Blog
      await expect(page.getByRole("heading", { level: 1, name: "Blog" })).toBeVisible({
        timeout: 90_000,
      });
      expect(new URL(page.url()).pathname).toBe("/admin/blog");
      await expect(page.locator("html")).toHaveAttribute("data-theme", tema);
      await expect(page.locator(".animate-spin, .animate-pulse")).toHaveCount(0, {
        timeout: 60_000,
      });
      await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
      await page.addStyleTag({
        content: "*,*::before,*::after{transition:none!important;animation:none!important}",
      });
      await conferirAxe(page, `plataforma /admin/blog (super_admin) ${tema}`);
    } finally {
      await ctx.close();
    }
  });

// passada de responsividade: toda tela em 360, 390, 768 e 1280 px, nos dois temas, sem estouro
// lateral, controles de 44 px em toque, axe (contraste AA) e foco nunca atrás de barra fixa
for (const tema of TEMAS)
  for (const l of LARGURAS_DA_PASSADA)
    test(`plataforma: medidas, contraste e foco, ${l.nome}, ${tema}`, async ({ browser }) => {
      // todas as telas numa sessão só (axe, medida e Tab em cada)
      test.setTimeout(1_500_000);
      const ctx = await abrirContexto(browser, l, tema, {
        storageState: sessaoComSegundoFator(),
      });
      const page = await ctx.newPage();
      const problemas: string[] = [];
      try {
        for (const caminho of TELAS) {
          // uma tela com defeito entra na lista e as outras seguem sendo medidas
          try {
            await abrirTela(page, caminho, tema);
            await conferirAxe(page, `medidas ${caminho} ${l.nome} ${tema}`);
          } catch (erro) {
            problemas.push(
              `${caminho}: ${(erro as Error).message.split("\n").slice(0, 3).join(" ")}`,
            );
            continue;
          }
          const m = await medirTela(page, l.celular);
          if (m.estouro)
            problemas.push(`${caminho}: rolagem horizontal ${JSON.stringify(m.estouro)}`);
          for (const f of m.foraDaTela) problemas.push(`${caminho}: fora da tela ${f}`);
          for (const a of m.alvosPequenos) problemas.push(`${caminho}: toque pequeno ${a}`);
          for (const quem of await focoEncoberto(page))
            problemas.push(`${caminho}: "${quem}" focado atrás de barra fixa`);
        }
        expect(problemas).toEqual([]);
      } finally {
        await ctx.close();
      }
    });

/**
 * F17 (fatia 1): as telas da plataforma com tabela, a 390 px. A passada acima já garante que a PÁGINA não
 * estoura nem tem alvo pequeno; o que ela não diz é quanto cada tabela rola de lado e se a ação principal da
 * linha fica à vista sem rolar. Os números vão para o relatório (anotação e anexo "tabelas-390") e decidem a
 * fatia 3 (cartões no celular nas listas que o operador usa). O que reprova é a REGRA: uma tabela que rola de
 * lado tem de ser uma região nomeada e alcançável pelo teclado (WCAG 2.1.1), como o componente Table faz.
 */
const TELAS_COM_TABELA = [
  "/platform/activations",
  "/platform/barbershops",
  "/platform/imports",
  "/platform/sofia-recomendacoes",
  "/platform/users",
] as const;

/** a largura do celular comum da passada, achada pelo valor (não pela posição no array) */
const LARGURA_390 = LARGURAS_DA_PASSADA.find((l) => l.width === 390)!;

type MedidaDeTabela = {
  tabela: number;
  colunas: number;
  linhas: number;
  largura: number;
  visivel: number;
  vezes: number;
  rolaDeLado: boolean;
  regiaoNomeada: boolean;
  primeiraColunaPx: number;
  acoesNaPrimeiraLinha: number;
  acoesFora: number;
  /** não há ancestral que role: a largura medida é a da página */
  semRegiaoQueRola: boolean;
};

test("plataforma: tabelas a 390 px (quanto rolam de lado e se a ação fica à vista)", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const ctx = await abrirContexto(browser, LARGURA_390, "light", {
    storageState: sessaoComSegundoFator(),
  });
  const page = await ctx.newPage();
  const relatorio: Record<string, MedidaDeTabela[] | string> = {};
  const faltas: string[] = [];
  let medidas = 0;
  try {
    for (const caminho of TELAS_COM_TABELA) {
      try {
        await abrirTela(page, caminho, "light");
      } catch (erro) {
        relatorio[caminho] = `não abriu: ${(erro as Error).message.split("\n")[0]}`;
        continue;
      }
      // a lista chega por uma leitura assíncrona: espera a primeira tabela (ou o fim do prazo, quando a tela
      // está sem dados) antes de medir, para o relatório não registrar uma tabela ainda vazia
      await page
        .locator("main table")
        .first()
        .waitFor({ state: "visible", timeout: 15_000 })
        .catch(() => {});
      const tabelas = await page.evaluate((): MedidaDeTabela[] => {
        const visivel = (el: Element) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
        };
        const quemRola = (el: Element) => {
          for (let p = el.parentElement; p; p = p.parentElement) {
            if (/(auto|scroll)/.test(getComputedStyle(p).overflowX)) return p as HTMLElement;
          }
          return null;
        };
        return [...document.querySelectorAll("table")].filter(visivel).map((t, i) => {
          const regiao = quemRola(t);
          const largura = regiao?.scrollWidth ?? t.scrollWidth;
          const visivelPx = regiao?.clientWidth ?? document.documentElement.clientWidth;
          const caixa = (regiao ?? document.documentElement).getBoundingClientRect();
          const acoes = [
            ...t.querySelectorAll("tbody tr:first-child td:last-child :is(a[href], button)"),
          ].filter(visivel);
          const fora = acoes.filter((a) => {
            const r = a.getBoundingClientRect();
            return r.right > caixa.right + 1 || r.left < caixa.left - 1;
          });
          const primeira = t.querySelector("thead th:first-child, tbody td:first-child");
          return {
            tabela: i,
            colunas: t.querySelectorAll("thead th").length,
            linhas: t.querySelectorAll("tbody tr").length,
            largura,
            visivel: visivelPx,
            vezes: Math.round((largura / Math.max(visivelPx, 1)) * 10) / 10,
            rolaDeLado: largura > visivelPx + 1,
            regiaoNomeada:
              !!regiao &&
              regiao.getAttribute("role") === "region" &&
              !!regiao.getAttribute("aria-label") &&
              regiao.tabIndex === 0,
            primeiraColunaPx: Math.round(primeira?.getBoundingClientRect().width ?? 0),
            acoesNaPrimeiraLinha: acoes.length,
            acoesFora: fora.length,
            semRegiaoQueRola: !regiao,
          };
        });
      });
      relatorio[caminho] = tabelas.length ? tabelas : "sem tabela visível (sem dados na fixture?)";
      medidas += tabelas.length;
      for (const t of tabelas)
        if (t.rolaDeLado && !t.regiaoNomeada)
          faltas.push(
            t.semRegiaoQueRola
              ? `${caminho} tabela ${t.tabela}: estoura a PÁGINA (${t.largura}px em ${t.visivel}px), fora de qualquer região que rola`
              : `${caminho} tabela ${t.tabela}: rola de lado (${t.largura}px em ${t.visivel}px) sem ser uma região nomeada e alcançável pelo teclado`,
          );
    }
  } finally {
    await ctx.close();
  }
  const texto = JSON.stringify(relatorio, null, 2);
  // a anotação é um resumo por tela (o anexo tem tudo); o log só a contagem
  const resumo = Object.entries(relatorio)
    .map(([caminho, v]) =>
      typeof v === "string"
        ? `${caminho}: ${v}`
        : `${caminho}: ${v.map((t) => `${t.colunas} col, ${t.vezes}x, ${t.rolaDeLado ? "rola" : "cabe"}, ações fora ${t.acoesFora}/${t.acoesNaPrimeiraLinha}`).join(" | ")}`,
    )
    .join("\n");
  test.info().annotations.push({ type: "tabelas-390", description: resumo });
  await test.info().attach("tabelas-390.json", { body: texto, contentType: "application/json" });
  console.log(
    `tabelas-390: ${medidas} tabela(s) medida(s) em ${TELAS_COM_TABELA.length} telas; ${faltas.length} falta(s)`,
  );
  // sem nenhuma tabela medida o teste não provaria nada: a fixture ou a tela mudou
  expect(medidas, "nenhuma tabela foi medida nas cinco telas").toBeGreaterThan(0);
  expect(faltas).toEqual([]);
});
