import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  abrirContexto,
  carregarTela,
  LARGURAS,
  TEMAS,
  type Largura,
  type Tema,
} from "./support/axe";
import { sessaoAoAbrir } from "./support/equipe-de-teste";
import { medirTela } from "./support/medidas-de-tela";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Capturas para a homologação (item 15, fatia 15a: Agenda e Início), em 390 e
 * 1280 nos dois temas, com a dona da fixture sintética
 * (tests/e2e/fixtures/homologacao-capturas.sql). Cada captura:
 *   - espera a tela pronta (carregarTela: título, tema, nada carregando, sem
 *     animação) e confere o tema pedido e que não há rolagem horizontal;
 *   - grava a PNG e o TEXTO VISÍVEL da tela ao lado (o executor recusa token,
 *     chave ou endereço interno nesse texto: o artefato do CI é público);
 *   - acrescenta uma linha a registro.jsonl (o executor monta o índice e o
 *     manifest a partir dele).
 * Nada é gravado no banco: o aviso de fora do expediente sai pelo "Voltar".
 * Executor: scripts/e2e/homologacao-capturas-banco-local.sh.
 */

const LOJA_ID = "e5c00000-0000-4000-8000-0000000000a0";
const TOKEN = process.env.E2E_HOMOLOG_TOKEN ?? "";

test.describe.configure({ mode: "serial", timeout: 300_000 });

type Captura = { tela: string; estado: string; arquivo: string; largura: number; tema: Tema };

async function capturar(
  page: Page,
  l: Largura,
  tema: Tema,
  tela: string,
  estado: string,
  alvo?: Locator,
) {
  const pasta = requireE2EEnv("E2E_CAPTURAS");
  await expect(page.locator("html")).toHaveAttribute("data-theme", tema);
  const medidas = await medirTela(page, l.celular);
  expect(medidas.estouro, `${tela}/${estado} ${l.nome} ${tema}: rolagem horizontal`).toBeNull();
  const base = `${tela}--${estado}--${l.width}--${tema}`;
  // campos com um ENDEREÇO (o link público da loja usa o domínio real do build):
  // o domínio vira exemplo.test no próprio campo antes da captura, e a checagem
  // lê esse mesmo valor (uma máscara do Playwright sai deslocada na página inteira
  // e deixaria o domínio real à mostra)
  await page.evaluate(() => {
    for (const el of Array.from(document.querySelectorAll("input, textarea"))) {
      const campo = el as HTMLInputElement | HTMLTextAreaElement;
      if (/^https?:\/\//i.test(campo.value.trim())) {
        campo.value = campo.value.trim().replace(/^https?:\/\/[^/]+/i, "https://exemplo.test");
      }
    }
  });
  if (alvo) await alvo.screenshot({ path: join(pasta, `${base}.png`) });
  else await page.screenshot({ path: join(pasta, `${base}.png`), fullPage: true });
  // tudo o que a imagem pode mostrar, como texto (a checagem de segredo do
  // executor lê este arquivo, não o PNG): o texto visível, o valor dos campos,
  // placeholder/alt/title/aria-label, o texto de SVG, o content de ::before e
  // ::after e o endereço das imagens. O que pinta pixels fora do DOM (canvas,
  // iframe, vídeo) não teria texto para conferir: a captura recusa.
  // a página inteira, mesmo na captura de um elemento: um aviso flutuante pode
  // cair dentro do recorte
  const raiz = page.locator("body");
  const visivel = await raiz.innerText();
  const { textos, semTexto } = await raiz.evaluate((el) => {
    const partes: string[] = [];
    const opacos: string[] = [];
    for (const n of [el, ...Array.from(el.querySelectorAll("*"))]) {
      if (n instanceof HTMLInputElement || n instanceof HTMLTextAreaElement) partes.push(n.value);
      if (n instanceof HTMLImageElement) {
        // da própria página, só o caminho (a origem é o app de teste); de fora, inteiro
        const u = new URL(n.currentSrc || n.src, location.href);
        partes.push(u.origin === location.origin ? u.pathname + u.search : u.href);
      }
      if (
        n instanceof HTMLCanvasElement ||
        n instanceof HTMLIFrameElement ||
        n instanceof HTMLVideoElement
      )
        opacos.push(n.tagName.toLowerCase());
      if (n instanceof SVGElement && (n.tagName === "text" || n.tagName === "title"))
        partes.push(n.textContent ?? "");
      for (const a of ["placeholder", "alt", "title", "aria-label"]) {
        const v = n.getAttribute(a);
        if (v) partes.push(v);
      }
    }
    // o content de ::before/::after vem das folhas de estilo: todas as regras de
    // uma vez (um superconjunto do que aparece; folha ilegível recusa a captura)
    const regras = (lista: CSSRuleList): void => {
      for (const r of Array.from(lista)) {
        if (r instanceof CSSStyleRule && /::?(before|after)/.test(r.selectorText)) {
          const c = r.style.getPropertyValue("content");
          if (c && c !== "none" && c !== "normal") partes.push(c);
        }
        if ("cssRules" in r) regras((r as CSSGroupingRule).cssRules);
      }
    };
    for (const folha of Array.from(document.styleSheets)) {
      try {
        regras(folha.cssRules);
      } catch {
        opacos.push(`folha de estilo ilegível: ${folha.href ?? "inline"}`);
      }
    }
    return { textos: partes.join("\n"), semTexto: opacos };
  });
  expect(semTexto, `${base}: elementos que pintam fora do DOM`).toEqual([]);
  writeFileSync(join(pasta, `${base}.txt`), `${visivel}\n${textos}`);
  const linha: Captura = { tela, estado, arquivo: `${base}.png`, largura: l.width, tema };
  appendFileSync(join(pasta, "registro.jsonl"), `${JSON.stringify(linha)}\n`);
}

/**
 * A Agenda na aba pedida, montada: no Dia, a coluna do profissional da fixture;
 * nas outras (no celular a Semana é uma lista por dia e a aba Lista é a tela
 * nova; o Mês, a contagem por dia), a aba selecionada e o painel dela com os
 * atendimentos da fixture. No celular o Dia mostra UMA coluna, a do seletor de
 * profissional: a captura escolhe o profissional da fixture nele.
 */
async function agendaNaAba(page: Page, tema: Tema, aba: string) {
  await carregarTela(page, "/admin/agenda", /^Agenda$/, tema);
  const guia = page.getByRole("tab", { name: aba, exact: true });
  await guia.click();
  await expect(guia).toHaveAttribute("aria-selected", "true");
  if (aba === "Dia" && (page.viewportSize()?.width ?? Infinity) <= 767) {
    // o seletor só existe no celular (campo nativo "Profissional")
    await page
      .getByRole("combobox", { name: "Profissional", exact: true })
      .selectOption({ label: "Rafael Exemplo" });
  }
  if (aba === "Dia") {
    await expect(colunaDoRafael(page)).toBeVisible({ timeout: 30_000 });
  } else {
    await expect(page.getByRole("tabpanel").first()).toContainText(/Exemplo|\d+ agend\./, {
      timeout: 30_000,
    });
  }
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  await expect(page.locator(".animate-spin, .animate-pulse")).toHaveCount(0, { timeout: 30_000 });
}

/**
 * O nome do profissional da fixture na grade do Dia. No celular o seletor de
 * profissional (campo nativo) também traz o nome numa <option> escondida: ela
 * não conta como "a coluna na tela".
 */
function colunaDoRafael(page: Page): Locator {
  return page.getByText("Rafael Exemplo").and(page.locator(":not(option)")).first();
}

/** Amanhã no fuso da loja, "AAAA-MM-DD" (dia aberto na fixture). */
function amanhaNaLoja(): string {
  const hoje = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const d = new Date(`${hoje}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * O diálogo "Novo agendamento" aberto pelo botão do topo, AMANHÃ (hoje, um
 * horário que já passou tem outra recusa), já preenchido.
 */
async function novoAgendamento(page: Page, tema: Tema, hora: string) {
  await agendaNaAba(page, tema, "Dia");
  await page.getByLabel("Data").fill(amanhaNaLoja());
  await expect(colunaDoRafael(page)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Novo", exact: true }).click();
  const dialogo = page.getByRole("dialog", { name: "Novo agendamento" });
  await expect(dialogo).toBeVisible();
  // pelo botão do topo o diálogo pede o profissional, o cliente (lista com busca)
  // e o serviço: cada campo pelo nome, com limite curto (nada de esperar à toa)
  const curto = { timeout: 15_000 };
  await dialogo.locator('input[type="time"]').fill(hora, curto);
  await dialogo.getByRole("combobox", { name: /Profissional/ }).click(curto);
  await page.getByRole("option", { name: "Rafael Exemplo" }).click(curto);
  await dialogo.getByRole("option", { name: /Ana Exemplo/ }).click(curto);
  await dialogo.getByRole("combobox", { name: /Serviço/ }).click(curto);
  await page.getByRole("option", { name: /Corte Exemplo/ }).click(curto);
  return dialogo;
}

for (const tema of TEMAS)
  for (const l of LARGURAS)
    test(`capturas da homologação: Agenda e Início, ${l.nome}, ${tema}`, async ({ browser }) => {
      assertMutableE2ETarget("capturas da homologação");
      requireE2EEnv("E2E_HOMOLOG_TOKEN");
      const ctx = await abrirContexto(browser, l, tema);
      try {
        await sessaoAoAbrir(
          ctx,
          "e2e-homolog-dona@exemplo.test",
          requireE2EEnv("E2E_HOMOLOG_SENHA"),
          `admin:owner:${LOJA_ID}`,
        );
        const page = await ctx.newPage();

        // o app lê ESTE banco: o nome da loja traz o token desta execução (no
        // celular ele fica no menu fechado: basta estar na página)
        await carregarTela(page, "/admin", /O que vamos resolver hoje\?/, tema);
        await expect(page.getByText(new RegExp(TOKEN)).first()).toBeAttached({ timeout: 30_000 });

        // Início: os indicadores dos últimos 30 dias e a saúde do sistema
        await expect(page.getByRole("button", { name: "30 dias" })).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await capturar(page, l, tema, "inicio", "indicadores-30-dias");
        const saude = page
          .locator("div", { has: page.getByText("Saúde do Sistema") })
          .filter({ has: page.getByText("WhatsApp", { exact: true }) })
          .last();
        await saude.scrollIntoViewIfNeeded();
        await capturar(page, l, tema, "inicio", "saude-do-sistema", saude);

        // Agenda: no celular a Lista do dia (a tela nova), depois Dia, Semana, Mês e
        // "Por situação"
        if (l.celular) {
          await agendaNaAba(page, tema, "Lista");
          await capturar(page, l, tema, "agenda", "lista");
        }
        await agendaNaAba(page, tema, "Dia");
        await capturar(page, l, tema, "agenda", "dia");
        await agendaNaAba(page, tema, "Semana");
        await capturar(page, l, tema, "agenda", "semana");
        await agendaNaAba(page, tema, "Mês");
        await capturar(page, l, tema, "agenda", "mes");
        await agendaNaAba(page, tema, "Por situação");
        await capturar(page, l, tema, "agenda", "por-situacao");

        // o diálogo "Novo agendamento" e o aviso de fora do expediente (sem gravar)
        const dialogo = await novoAgendamento(page, tema, "07:30");
        await capturar(page, l, tema, "agenda", "novo-agendamento", dialogo);
        await dialogo.getByRole("button", { name: "Salvar" }).click();
        const aviso = page.getByRole("alertdialog", { name: "Marcar mesmo assim?" });
        await expect(aviso).toBeVisible({ timeout: 30_000 });
        await expect(aviso).toContainText(/fora do expediente da loja/i);
        await capturar(page, l, tema, "agenda", "aviso-fora-do-expediente", aviso);
        await aviso.getByRole("button", { name: "Voltar" }).click();
        await expect(aviso).toBeHidden();
        await dialogo.getByRole("button", { name: "Cancelar" }).click();
        await expect(dialogo).toBeHidden();
        await expect(page.getByText("Agendamento criado")).toHaveCount(0);
      } finally {
        await ctx.close();
      }
      appendFileSync(requireE2EEnv("E2E_HOMOLOG_MARCA"), `${l.width}-${tema}:${TOKEN}\n`);
    });
