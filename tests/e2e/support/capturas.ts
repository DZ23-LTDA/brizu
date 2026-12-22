import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";

import type { Largura, Tema } from "./axe";
import { medirTela } from "./medidas-de-tela";
import { requireE2EEnv } from "./safety";

/**
 * O Chromium das capturas abre com a interface em português (PH-16). O locale e o
 * fuso do contexto (playwright.config.ts, abrirContexto) já valem para Intl e para o
 * Accept-Language, mas os campos nativos de data e hora (input type=date/time) são
 * desenhados pelo idioma da INTERFACE do navegador: sem ele a captura mostrava
 * "12/21/2026" e "07:30 AM", que nenhum usuário brasileiro vê. No Linux (o runner do
 * CI) o Chromium ignora --lang: o idioma da interface e o locale ICU do renderer vêm
 * das variáveis de ambiente (LC_ALL, depois LC_MESSAGES e LANG; LANGUAGE para a
 * interface), e o runner traz C.UTF-8. Por isso o processo do navegador recebe as
 * variáveis em pt-BR; o --lang fica para Windows e macOS. A ICU lê as variáveis
 * mesmo sem o locale pt_BR instalado no sistema. Uso em cada spec de captura:
 * test.use(CHROMIUM_EM_PORTUGUES). Não vale para os outros e2e, que não dependem
 * disso.
 */
export const CHROMIUM_EM_PORTUGUES = {
  launchOptions: {
    args: ["--lang=pt-BR"],
    env: {
      // o navegador herda o ambiente do processo (o padrão do Playwright), só com o idioma trocado
      ...Object.fromEntries(
        Object.entries(process.env).filter((par): par is [string, string] => par[1] !== undefined),
      ),
      LC_ALL: "pt_BR.UTF-8",
      LANG: "pt_BR.UTF-8",
      LANGUAGE: "pt_BR:pt",
    },
  },
};

/**
 * Uma captura da homologação (comum aos specs homologacao-*.spec.ts; o executor
 * scripts/e2e/homologacao-capturas-banco-local.sh monta o índice e o manifest e
 * faz a checagem de segredo e de PII sobre o que ela grava). Cada captura:
 *   - confere o tema pedido e que não há rolagem horizontal;
 *   - grava a PNG e o TEXTO VISÍVEL da tela ao lado (o executor recusa token,
 *     chave, endereço interno ou dado pessoal fora da faixa sintética nesse texto:
 *     o artefato do CI é público);
 *   - acrescenta uma linha a registro.jsonl.
 */
export type Captura = {
  tela: string;
  estado: string;
  arquivo: string;
  largura: number;
  tema: Tema;
};

export async function capturar(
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
