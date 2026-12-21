/**
 * Passeio por teclado e foco visível (dimensão 6): o que o scanner (axe) não decide.
 *
 *  - `medirFocoAtual`: MEDE no navegador o indicador de foco do elemento com foco agora (contorno e
 *    anel de box-shadow, cada cor resolvida para RGBA por um pixel de canvas, e o fundo composto
 *    pela cadeia de pais) e entrega à conta de support/contraste-do-foco.ts (3:1 e 2 px);
 *  - `conferirFocoVisivel`: reprova quando o foco atual não tem indicador que cumpra os limites;
 *  - `passeioDoDialogo`: percorre o diálogo aberto só com Tab e reprova parada fora dele, sem nome
 *    acessível ou sem foco visível, e o foco que escapa (armadilha ao contrário);
 *  - `abrirPeloTeclado` e `fecharComEscDevolveFoco`: Enter abre; Esc fecha e o foco VOLTA ao gatilho.
 *
 * Limite conhecido: o fundo vem das cores de fundo da cadeia de pais; imagem ou degradê de fundo
 * não entram (nessas telas o contraste sobre foto é conferido à parte, em contraste-foto.spec.ts).
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { avaliarFoco, type MedidaDoFoco } from "./contraste-do-foco";

/** mede no navegador o indicador de foco do elemento que o tem agora; null se o foco está no corpo */
export async function medirFocoAtual(page: Page): Promise<MedidaDoFoco | null> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body || el === document.documentElement) return null;

    // qualquer sintaxe de cor (rgb, oklch, color-mix, nome) vira RGBA pelo desenho de um pixel
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const rgba = (cor: string): [number, number, number, number] => {
      if (!ctx) return [0, 0, 0, 0];
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0,0,0,0)";
      ctx.fillStyle = cor;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0, (d[3] ?? 0) / 255];
    };
    const sobre = (
      topo: [number, number, number, number],
      base: [number, number, number, number],
    ): [number, number, number, number] => {
      const a = topo[3];
      return [
        Math.round(topo[0] * a + base[0] * (1 - a)),
        Math.round(topo[1] * a + base[1] * (1 - a)),
        Math.round(topo[2] * a + base[2] * (1 - a)),
        1,
      ];
    };
    /** o fundo composto da cadeia de pais, de fora para dentro, sobre o branco do navegador */
    const fundoDe = (
      alvo: Element | null,
      incluirAlvo: boolean,
    ): [number, number, number, number] => {
      const cadeia: Element[] = [];
      for (
        let p: Element | null = incluirAlvo ? alvo : (alvo?.parentElement ?? null);
        p;
        p = p.parentElement
      ) {
        cadeia.unshift(p);
      }
      let fundo: [number, number, number, number] = [255, 255, 255, 1];
      for (const n of cadeia) fundo = sobre(rgba(getComputedStyle(n).backgroundColor), fundo);
      return fundo;
    };
    const px = (v: string) => Number.parseFloat(v) || 0;
    /** separa por espaço ou vírgula FORA de parênteses */
    const partir = (texto: string, sep: string): string[] => {
      const partes: string[] = [];
      let nivel = 0;
      let atual = "";
      for (const ch of texto) {
        if (ch === "(") nivel += 1;
        if (ch === ")") nivel -= 1;
        if (ch === sep && nivel === 0) {
          if (atual.trim()) partes.push(atual.trim());
          atual = "";
        } else atual += ch;
      }
      if (atual.trim()) partes.push(atual.trim());
      return partes;
    };

    const cs = getComputedStyle(el);
    const sombras =
      cs.boxShadow === "none"
        ? []
        : partir(cs.boxShadow, ",").map((s) => {
            const fichas = partir(s, " ");
            const interna = fichas.includes("inset");
            const numeros = fichas.filter((f) => /^-?[\d.]+(px)?$/.test(f)).map(px);
            const cor =
              fichas.find((f) => f !== "inset" && !/^-?[\d.]+(px)?$/.test(f)) ?? "rgba(0,0,0,0)";
            return {
              cor: rgba(cor),
              desfoque: numeros[2] ?? 0,
              espalhamento: numeros[3] ?? 0,
              interna,
            };
          });
    const nome = (el.getAttribute("aria-label") || el.textContent || "")
      .trim()
      .replace(/\s+/g, " ");
    return {
      alvo: `${el.tagName.toLowerCase()} "${nome.slice(0, 40)}"`,
      outline: {
        estilo: cs.outlineStyle,
        largura: px(cs.outlineWidth),
        deslocamento: px(cs.outlineOffset),
        cor: rgba(cs.outlineColor),
      },
      sombras,
      fundoAoRedor: fundoDe(el, false),
      fundoDoElemento: fundoDe(el, true),
    };
  });
}

/** reprova quando o elemento com foco agora não tem indicador de foco que cumpra 3:1 e 2 px */
export async function conferirFocoVisivel(page: Page, rotulo: string): Promise<void> {
  const medida = await medirFocoAtual(page);
  expect(medida, `${rotulo}: nenhum elemento com foco`).not.toBeNull();
  if (!medida) return;
  const avaliacao = avaliarFoco(medida);
  expect(avaliacao.ok, `${rotulo}: foco invisível em ${medida.alvo}: ${avaliacao.motivo}`).toBe(
    true,
  );
}

type Parada = { chave: string; dentro: boolean; temNome: boolean; repetida: boolean };

/** o nome acessível "de bolso" do elemento com foco: rótulo ARIA, rótulo de campo, texto ou título */
async function lerParada(page: Page, dialogo: Locator): Promise<Parada> {
  const caixa = await dialogo.elementHandle();
  return page.evaluate((raiz) => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) {
      return { chave: "(corpo)", dentro: false, temNome: false, repetida: false };
    }
    // a volta se reconhece pelo PRÓPRIO elemento (não pela posição, que muda quando o diálogo rola)
    const vistos = ((window as unknown as { __passeio?: WeakSet<Element> }).__passeio ??=
      new WeakSet<Element>());
    const repetida = vistos.has(el);
    vistos.add(el);
    const ids = (el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
    const porId = ids
      .map((i) => document.getElementById(i)?.textContent?.trim() ?? "")
      .join(" ")
      .trim();
    const rotulos =
      "labels" in el
        ? [...((el as HTMLInputElement).labels ?? [])]
            .map((l) => l.textContent?.trim() ?? "")
            .join(" ")
            .trim()
        : "";
    const nome = (
      el.getAttribute("aria-label") ||
      porId ||
      rotulos ||
      el.getAttribute("title") ||
      el.getAttribute("placeholder") ||
      (el.textContent || "").trim() ||
      (el as HTMLInputElement).value ||
      ""
    ).trim();
    const r = el.getBoundingClientRect();
    return {
      chave: `${el.tagName}|${nome}|${Math.round(r.left)}|${Math.round(r.top)}`,
      dentro: raiz ? raiz.contains(el) : false,
      temNome: nome.length > 0,
      repetida,
    };
  }, caixa);
}

/**
 * Tab pelo diálogo aberto até o foco voltar à primeira parada (uma volta) ou o teto. Reprova parada
 * fora do diálogo (o foco escapou), sem nome acessível, sem foco visível, e volta que não fecha.
 */
export async function passeioDoDialogo(
  page: Page,
  dialogo: Locator,
  rotulo: string,
): Promise<{ paradas: number }> {
  const problemas: string[] = [];
  const vistas: string[] = [];
  let fechouAVolta = false;
  // o teto sai do número REAL de controles focáveis visíveis do diálogo (mais o que já tinha o
  // foco ao abrir e a parada que fecha a volta), não de uma constante
  const focaveis = await dialogo.evaluate(
    (raiz) =>
      [
        ...raiz.querySelectorAll<HTMLElement>(
          'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])',
        ),
      ].filter(
        (e) =>
          !e.hasAttribute("disabled") &&
          e.getAttribute("type") !== "hidden" &&
          e.getAttribute("tabindex") !== "-1" &&
          e.getClientRects().length > 0,
      ).length,
  );
  const teto = focaveis + 3;
  await page.evaluate(() => {
    (window as unknown as { __passeio?: WeakSet<Element> }).__passeio = new WeakSet<Element>();
  });
  for (let i = 0; i < teto; i += 1) {
    await page.keyboard.press("Tab");
    const parada = await lerParada(page, dialogo);
    if (parada.repetida) {
      fechouAVolta = true;
      break;
    }
    vistas.push(parada.chave);
    if (!parada.dentro) problemas.push(`o foco escapou do diálogo em ${parada.chave}`);
    if (!parada.temNome) problemas.push(`parada sem nome acessível: ${parada.chave}`);
    const medida = await medirFocoAtual(page);
    if (medida) {
      const av = avaliarFoco(medida);
      if (!av.ok) problemas.push(`foco invisível em ${medida.alvo}: ${av.motivo}`);
    }
  }
  expect(vistas.length, `${rotulo}: o diálogo não tem parada de teclado`).toBeGreaterThan(0);
  // primeiro o que o foco mostrou (a lista dos problemas), depois se a volta fechou
  expect(problemas, `${rotulo}: problemas de teclado e foco`).toEqual([]);
  expect(
    fechouAVolta,
    `${rotulo}: o Tab não fechou a volta em ${teto} paradas (${focaveis} controles focáveis): armadilha?`,
  ).toBe(true);
  return { paradas: vistas.length };
}

/** Enter no gatilho (com o foco nele) abre o diálogo */
export async function abrirPeloTeclado(page: Page, gatilho: Locator, alvo: Locator): Promise<void> {
  await gatilho.focus();
  await page.keyboard.press("Enter");
  await expect(alvo).toBeVisible();
}

/** Esc fecha o diálogo e o foco VOLTA ao gatilho (WCAG 2.4.3) */
export async function fecharComEscDevolveFoco(
  page: Page,
  alvo: Locator,
  gatilho: Locator,
): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(alvo).toHaveCount(0);
  await expect(gatilho).toBeFocused();
}
