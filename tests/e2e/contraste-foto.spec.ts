import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import {
  A_REGISTRAR,
  CONFERIDOS_NA_TELA,
  ehDoRodape,
  type Conferido,
} from "../support/contraste-na-tela";

/**
 * Contraste de texto sobre foto, degradê ou textura, com pixels reais.
 *
 * O teste unitário de contraste calcula todo par a partir dos tokens, mas sobre
 * foto o fundo não sai do código: ele aceita esses textos só se o bloco estiver
 * em CONFERIDOS_NA_TELA. Aqui cada entrada é medida de novo, em desktop e
 * celular, nos dois temas:
 *  - modo "bloco": cada texto visível do bloco, com o mínimo do tamanho da
 *    fonte (3:1 para texto grande, 4,5:1 para o resto);
 *  - modo "elemento": cada elemento do seletor com o ponteiro em cima (hover),
 *    com o mínimo da entrada (4,5 texto, 3 ícone).
 * A pior razão também tem de ficar perto da registrada (números digitados que
 * não batem com a tela reprovam).
 *
 * Medida: a cor de texto computada (com o alfa dela e a opacidade dos
 * ancestrais) composta sobre cada pixel de fundo atrás das letras (as caixas de
 * linha do texto, ou do ícone), lido de uma captura feita com o texto do escopo
 * invisível (cor, sublinhado, sombra e ::before/::after).
 */

const luz = ([r, g, b]: number[]) => {
  const f = (x: number) => {
    const c = x / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const razao = (a: number[], b: number[]) => {
  const [x, y] = [luz(a), luz(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
/**
 * Cor de texto [r, g, b, a] (a de 0 a 255) composta sobre o fundo [r, g, b],
 * em sRGB codificado como o Chromium pinta: text-white/90 não é branco cheio.
 */
const sobre = ([r, g, b, a]: number[], fundo: number[]) =>
  [r, g, b].map((c, i) => (a / 255) * c + (1 - a / 255) * fundo[i]);

test("a composição respeita a opacidade do texto (branco a 90% ≠ branco)", () => {
  const fundo = [120, 130, 150];
  expect(razao(sobre([255, 255, 255, 230], fundo), fundo)).toBeLessThan(
    razao(sobre([255, 255, 255, 255], fundo), fundo),
  );
});

/** Um pedaço de texto (ou ícone) a medir: onde está, de que cor, qual mínimo. */
type Unidade = {
  nome: string;
  rects: Array<{ x: number; y: number; width: number; height: number }>;
  cor: number[];
  minimo: number;
  /** caixa e cantos do elemento que recorta o fundo (modo elemento) */
  recorte?: { x: number; y: number; width: number; height: number; raio: number; borda: number };
};

/** Espera toda imagem visível (<img> e fundo em CSS, inclusive ::before/::after). */
async function imagensCarregadas(page: Page) {
  await page.evaluate(async () => {
    const naTela = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
    };
    const imgs = [...document.images].filter(naTela);
    await Promise.all(imgs.map((i) => i.decode().catch(() => undefined)));
    if (imgs.some((i) => !i.complete || i.naturalWidth === 0))
      throw new Error("imagem visível não carregou");
    const urls = [...document.querySelectorAll("body *")]
      .filter(naTela)
      .flatMap((el) =>
        [null, "::before", "::after"].flatMap((pseudo) =>
          [...getComputedStyle(el, pseudo).backgroundImage.matchAll(/url\("?([^")]+)"?\)/g)].map(
            (m) => m[1],
          ),
        ),
      );
    // data: já vem embutida no CSS (sem rede); só as de arquivo podem falhar
    for (const url of new Set(urls.filter((u) => !u.startsWith("data:")))) {
      const img = new Image();
      img.src = url;
      await img.decode().catch(() => {
        throw new Error(`imagem de fundo em CSS não carregou: ${url}`);
      });
    }
  });
}

/**
 * As unidades a medir dentro de `escopo`, na posição atual da página. Cor com o
 * alfa da cor e a opacidade dos ancestrais; mínimo pelo tamanho da fonte (modo
 * bloco) ou o da entrada (modo elemento).
 */
function unidadesDe(escopo: Locator, modo: Conferido["modo"], minimo?: number) {
  return escopo.evaluate(
    (el, { modo, minimo }) => {
      const corDe = (e: Element) => {
        const c = document.createElement("canvas").getContext("2d")!;
        c.fillStyle = getComputedStyle(e).color;
        c.fillRect(0, 0, 1, 1);
        const d = Array.from(c.getImageData(0, 0, 1, 1).data);
        let opacidade = 1;
        for (let p: Element | null = e; p; p = p.parentElement)
          opacidade *= Number(getComputedStyle(p).opacity);
        d[3] = Math.round(d[3] * opacidade);
        return d;
      };
      const caixaDe = (q: DOMRect) => ({
        x: q.x - 2,
        y: q.y - 2,
        width: q.width + 4,
        height: q.height + 4,
      });
      const textos: Array<{ no: Text; pai: Element }> = [];
      const passo = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t = passo.nextNode() as Text | null; t; t = passo.nextNode() as Text | null) {
        const pai = t.parentElement;
        if (!t.textContent?.trim() || !pai) continue;
        const estilo = getComputedStyle(pai);
        if (estilo.visibility === "hidden" || pai.closest("[aria-hidden='true']")) continue;
        // fora do layout (display:none, como hidden md:inline no celular): não aparece
        const faixa = document.createRange();
        faixa.selectNodeContents(t);
        if (![...faixa.getClientRects()].some((q) => q.width > 0 && q.height > 0)) continue;
        textos.push({ no: t, pai });
      }
      if (modo === "elemento") {
        const b = el.getBoundingClientRect();
        const rects = textos.flatMap(({ no }) => {
          const r = document.createRange();
          r.selectNodeContents(no);
          return [...r.getClientRects()];
        });
        if (rects.length === 0)
          rects.push(...[...el.querySelectorAll("svg")].map((s) => s.getBoundingClientRect()));
        return [
          {
            nome: (el.textContent ?? "").trim().slice(0, 30) || el.tagName,
            rects: rects.filter((q) => q.width > 0 && q.height > 0).map(caixaDe),
            cor: corDe(el),
            minimo: minimo ?? 4.5,
            recorte: {
              x: b.x,
              y: b.y,
              width: b.width,
              height: b.height,
              raio: parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0,
              borda: parseFloat(getComputedStyle(el).borderTopWidth) || 0,
            },
          },
        ];
      }
      return textos.map(({ no, pai }) => {
        const r = document.createRange();
        r.selectNodeContents(no);
        const estilo = getComputedStyle(pai);
        const px = parseFloat(estilo.fontSize);
        const negrito = Number(estilo.fontWeight) >= 700;
        // texto grande (WCAG): 24 px, ou 18,66 px em negrito
        const grande = px >= 24 || (negrito && px >= 18.66);
        return {
          nome: (no.textContent ?? "").trim().slice(0, 30),
          rects: [...r.getClientRects()].filter((q) => q.width > 0 && q.height > 0).map(caixaDe),
          cor: corDe(pai),
          minimo: grande ? 3 : 4.5,
        };
      });
    },
    { modo, minimo },
  ) as Promise<Unidade[]>;
}

/** O que a inspeção viu de uma unidade, na janela atual (o mesmo para medir e para diagnosticar). */
type Detalhe = {
  /** nenhuma caixa de texto (ou de ícone): não há onde medir */
  semCaixa: boolean;
  /** todas as caixas cabem inteiras na janela */
  cabe: boolean;
  /** seletor de quem cobre um pixel da caixa do texto, ou null */
  coberta: string | null;
  /** quem está no ponto coberto, de cima para baixo (com pointer-events forçado) */
  pilha: string[];
  /** primeira caixa e tamanho da janela, para ler "não cabe" sem adivinhar */
  caixa: string;
  /** pixels que só estavam cobertos na folga de 2 px (saem da conta sem reprovar) */
  foraN: number;
  /** pixels lidos para a razão; 0 com caixa que cabe e sem cobertura = nada dentro do recorte */
  amostras: number;
};

/**
 * A ÚNICA conferência de "cabe na janela" e de cobertura, e a leitura dos pixels. Roda dentro da
 * página, com o elemento do escopo e as unidades de `unidadesDe`. Com `b64` (a captura feita com o
 * texto invisível) devolve também a pior razão de cada unidade; sem ele (diagnóstico) só devolve o
 * que viu, pelo mesmo caminho: medir e diagnosticar não têm como discordar.
 */
async function inspecionar({
  b64,
  unidades,
  el,
}: {
  b64: string | null;
  unidades: Unidade[];
  el: Element;
}) {
  let ctx: CanvasRenderingContext2D | null = null;
  if (b64) {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
  }
  const luz = ([r, g, b]: number[]) => {
    const f = (x: number) => {
      const v = x / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  // com captura, a janela é a da imagem (o que se lê dela); sem captura (diagnóstico), a da página
  const largura = ctx ? ctx.canvas.width : innerWidth;
  const altura = ctx ? ctx.canvas.height : innerHeight;
  const naJanela = (u: (typeof unidades)[number]) =>
    u.rects.every(
      (q) => q.x >= 0 && q.y >= 0 && q.x + q.width <= largura && q.y + q.height <= altura,
    );
  const nomeDe = (e: Element) => {
    const rotulo = e.getAttribute("aria-label");
    if (rotulo) return `${e.tagName.toLowerCase()}[aria-label='${rotulo}']`;
    if (e.id) return `${e.tagName.toLowerCase()}#${e.id}`;
    const classes = [...e.classList].slice(0, 3).join(".");
    return e.tagName.toLowerCase() + (classes ? `.${classes}` : "");
  };
  // Texto coberto por algo de fora do bloco (aviso de cookies, cabeçalho
  // fixo) não é medido nesta posição: o pixel seria o da cobertura, não o
  // fundo do texto (o aviso de cookies deu 1,4:1 nas buscas do hero no CI).
  // A cobertura é conferida em CADA pixel que entra na conta, o mesmo da
  // leitura do print; o laço de conferir rola e tenta de novo, e coberto no
  // meio da janela reprova com o seletor de quem cobre. Camada que pinta com
  // pointer-events:none (inclusive ::before/::after, que o hit-test atribui
  // ao dono) some do hit-test: durante a consulta, tudo entra nele.
  const tudo = document.createElement("style");
  tudo.textContent = "*,*::before,*::after{pointer-events:auto!important}";
  document.head.appendChild(tudo);
  const detalhes: Detalhe[] = [];
  try {
    const razoes = unidades.map((u) => {
      const q0 = u.rects[0];
      const detalhe: Detalhe = {
        semCaixa: u.rects.length === 0,
        cabe: u.rects.length > 0 && naJanela(u),
        coberta: null,
        pilha: [],
        caixa:
          (q0
            ? `${Math.round(q0.x)},${Math.round(q0.y)} ${Math.round(q0.width)}x${Math.round(q0.height)}`
            : "sem caixa") +
          (u.recorte
            ? `; elemento ${Math.round(u.recorte.x)},${Math.round(u.recorte.y)} ${Math.round(u.recorte.width)}x${Math.round(u.recorte.height)}`
            : "") +
          ` na janela ${largura}x${altura}`,
        foraN: 0,
        amostras: 0,
      };
      detalhes.push(detalhe);
      if (!detalhe.cabe) return null;
      const dentro = (x: number, y: number) => {
        const k = u.recorte;
        if (!k) return true;
        const margem = k.borda + 1;
        if (
          x < k.x + margem ||
          y < k.y + margem ||
          x > k.x + k.width - margem ||
          y > k.y + k.height - margem
        )
          return false;
        const r = Math.min(k.raio, k.width / 2, k.height / 2);
        const cx = Math.min(Math.max(x, k.x + r), k.x + k.width - r);
        const cy = Math.min(Math.max(y, k.y + r), k.y + k.height - r);
        return Math.hypot(x - cx, y - cy) <= Math.max(0, r - k.borda - 1.5);
      };
      // Só a cobertura de FORA do bloco é conferida: o que um elemento de
      // dentro do bloco pinta sobre o texto (camada, degradê, filho, pseudo)
      // já está no pixel da captura, que é o fundo real que a medida usa.
      // De fora (aviso de cookies, cabeçalho fixo, qualquer camada de fora,
      // mesmo transparente: conservador) reprova com o seletor.
      // Um ancestral só deixa de contar na BORDA do elemento (até 1 px de dentro): ali o ponto do
      // hit-test cai no meio pixel entre a caixa e o contêiner, e o pixel da captura é o fundo real.
      // No miolo, o ancestral que responde é uma camada dele por cima (::before/::after com z-index
      // alto, por exemplo): isso cobre o texto e reprova com o seletor.
      const caixa = el.getBoundingClientRect();
      const naBorda = (x: number, y: number) =>
        x < caixa.x + 1 || y < caixa.y + 1 || x > caixa.right - 1 || y > caixa.bottom - 1;
      const descoberto = (topo: Element, x: number, y: number) =>
        topo === el || el.contains(topo) || (topo.contains(el) && naBorda(x, y));
      // Cobertura em TODO pixel inteiro da caixa de cada linha (passo de
      // 1 px, não a grade de 2 px da medição): uma faixa de 1 px também
      // aparece. A folga de 2 px que caixaDe põe em volta da linha fica fora
      // da caixa do texto por definição (é a margem do antisserrilhado): ali,
      // pixel coberto sai da conta sem reprovar (o título de /planos encosta
      // no cabeçalho fixo). Dentro da caixa do texto, coberto reprova.
      // conferência de UM pixel inteiro (memorizada): "ok" (descoberto),
      // "fora" (coberto só na folga: sai da conta) ou o seletor de quem cobre.
      // A mesma função vale para a varredura de 1 px e para cada pixel que a
      // medição lê: nenhum pixel medido escapa do hit-test.
      const visto = new Map<string, string>();
      const conferirPixel = (px: number, py: number, q: (typeof u.rects)[number]) => {
        const chave = `${px},${py}`;
        const ja = visto.get(chave);
        if (ja) return ja;
        const topo = document.elementFromPoint(px + 0.5, py + 0.5);
        let r = "ok";
        if (!topo || !descoberto(topo, px + 0.5, py + 0.5)) {
          const naFolga =
            px < q.x + 2 || py < q.y + 2 || px >= q.x + q.width - 2 || py >= q.y + q.height - 2;
          if (topo && naFolga) r = "fora";
          else {
            // de fora do bloco: o ancestral mais alto da cobertura que ainda
            // não contém o bloco; de dentro: o próprio elemento por cima
            let raiz: Element | null = topo;
            if (topo && !el.contains(topo))
              while (raiz?.parentElement && !raiz.parentElement.contains(el))
                raiz = raiz.parentElement;
            r = raiz ? `coberto:${nomeDe(raiz)}` : "coberto:nada (fora da janela)";
            detalhe.pilha = document
              .elementsFromPoint(px + 0.5, py + 0.5)
              .slice(0, 5)
              .map(nomeDe);
          }
        }
        visto.set(chave, r);
        return r;
      };
      const cobriu = (r: string) => {
        if (!r.startsWith("coberto:")) return false;
        detalhe.coberta = r.slice(8);
        return true;
      };
      for (const q of u.rects)
        for (let py = Math.floor(q.y); py <= Math.ceil(q.y + q.height); py++)
          for (let px = Math.floor(q.x); px <= Math.ceil(q.x + q.width); px++) {
            if (!dentro(px, py) && !dentro(px + 0.5, py + 0.5)) continue;
            if (cobriu(conferirPixel(px, py, q))) return null;
          }
      let pior = Infinity;
      let amostras = 0;
      const [tr, tg, tb, ta] = u.cor;
      for (const q of u.rects)
        for (let y = q.y; y < q.y + q.height; y += 2)
          for (let x = q.x; x < q.x + q.width; x += 2) {
            if (!dentro(x, y)) continue;
            const [px, py] = [Math.round(x), Math.round(y)];
            const r = conferirPixel(px, py, q);
            if (cobriu(r)) return null;
            if (r === "fora") {
              detalhe.foraN++;
              continue;
            }
            amostras++;
            if (!ctx) continue;
            const d = ctx.getImageData(px, py, 1, 1).data;
            const fundo = [d[0], d[1], d[2]];
            const texto = [tr, tg, tb].map((v, k) => (ta / 255) * v + (1 - ta / 255) * fundo[k]);
            const [a, b] = [luz(texto), luz(fundo)].sort((p, s) => s - p);
            pior = Math.min(pior, (a + 0.05) / (b + 0.05));
          }
      detalhe.amostras = amostras;
      return amostras ? pior : null;
    });
    return { razoes, detalhes };
  } finally {
    tudo.remove();
  }
}

/**
 * Captura a janela com o texto de `escopo` invisível e devolve, para cada
 * unidade inteiramente dentro da janela, a pior razão contra o fundo atrás das
 * letras. As que estão fora da janela ficam para a próxima captura.
 */
async function medirNaJanela(page: Page, escopo: Locator, unidades: Unidade[]) {
  // esconde o texto do escopo (cor, sublinhado, sombra, ::before/::after)
  await escopo.evaluate((el) => el.setAttribute("data-medindo-contraste", ""));
  const estilo = await page.addStyleTag({
    content:
      "[data-medindo-contraste],[data-medindo-contraste] *,[data-medindo-contraste] *::before,[data-medindo-contraste] *::after,[data-medindo-contraste]::before,[data-medindo-contraste]::after{color:transparent!important;text-decoration-color:transparent!important;text-shadow:none!important;-webkit-text-stroke:0!important;caret-color:transparent!important}",
  });
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))),
  );
  const png = (await page.screenshot({ scale: "css" })).toString("base64");
  await estilo.evaluate((s) => (s as Element).remove());
  await escopo.evaluate((el) => el.removeAttribute("data-medindo-contraste"));
  const alvo = await escopo.elementHandle();
  return page.evaluate(inspecionar, { b64: png, unidades, el: alvo! });
}

/** O mesmo que medirNaJanela vê (cabe, cobertura), sem captura e sem medir: para o diagnóstico. */
async function inspecionarNaJanela(page: Page, escopo: Locator, unidades: Unidade[]) {
  const alvo = await escopo.elementHandle();
  return page.evaluate(inspecionar, { b64: null, unidades, el: alvo! });
}

/** Por que uma unidade ficou sem medida, com tudo o que a inspeção viu (uma frase por unidade). */
function motivoSemMedida(nome: string, d: Detalhe | undefined) {
  if (!d) return `"${nome}" sem inspeção (a lista de unidades mudou entre a leitura e a captura)`;
  if (d.coberta)
    return `"${nome}" coberto por ${d.coberta} (pilha no ponto: ${d.pilha.join(" > ") || "?"})`;
  if (d.semCaixa) return `"${nome}" sem caixa de texto para medir`;
  if (!d.cabe) return `"${nome}" não cabe na janela para medir (${d.caixa})`;
  return `"${nome}" sem pixel para ler (${d.amostras} amostras, ${d.foraN} só na folga; ${d.caixa})`;
}

/** O que conferir mede: seletor, modo e mínimo (do registro ou do aviso de cookies). */
type Alvo = Pick<Conferido, "seletor" | "modo" | "minimo">;

/**
 * Pior razão e as unidades abaixo do mínimo, em todos os escopos da entrada.
 * `camada`: no modo bloco, o seletor tem de ser o elemento da camada de foto.
 */
async function conferir(page: Page, c: Alvo, { camada = true } = {}) {
  const escopos = page.locator(c.seletor);
  const n = await escopos.count();
  expect(n, `nada casou com ${c.seletor}`).toBeGreaterThan(0);
  let pior = Infinity;
  const falhas: string[] = [];
  /** as falhas que são "sem medida" (coberto, sem caixa, fora da janela), frases inteiras */
  const semMedida: string[] = [];
  for (let i = 0; i < n; i++) {
    const escopo = escopos.nth(i);
    // no modo bloco, o seletor é o próprio elemento da camada de foto/textura
    // (fundo-imagem dele, em ::before/::after ou num filho absolute com foto):
    // assim todo texto sobre ela, inclusive um que entre depois, é medido
    if (c.modo === "bloco" && camada)
      expect(
        await escopo.evaluate((el) => {
          const imagem = (e: Element, p?: string) =>
            getComputedStyle(e, p).backgroundImage !== "none";
          if (imagem(el) || imagem(el, "::before") || imagem(el, "::after")) return true;
          return [...el.children].some(
            (f) =>
              getComputedStyle(f).position === "absolute" &&
              (f.matches("img,picture,video") ||
                !!f.querySelector("img,picture,video") ||
                imagem(f)),
          );
        }),
        `${c.seletor} #${i}: não é o elemento da camada de foto/textura`,
      ).toBe(true);
    const medidos = new Set<number>();
    let total = 0;
    let rolou = 0;
    const tentativas: Record<number, number> = {};
    // vai rolando até medir cada unidade com ela inteira na janela
    for (let volta = 0; volta < 60; volta++) {
      const unidades = await unidadesDe(escopo, c.modo, c.minimo);
      total = unidades.length;
      const pendente = unidades.findIndex((_, k) => !medidos.has(k));
      if (pendente < 0) break;
      // a próxima unidade no meio da janela, sem animação de rolagem
      if (c.modo === "elemento") {
        await escopo.evaluate((el) =>
          el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }),
        );
        await escopo.hover();
      } else {
        const q = unidades[pendente].rects[0];
        await page.evaluate(
          (dy) => window.scrollBy({ top: dy, behavior: "instant" }),
          q ? q.y + q.height / 2 - (page.viewportSize()?.height ?? 0) / 2 : 0,
        );
      }
      await imagensCarregadas(page);
      const agora = await unidadesDe(escopo, c.modo, c.minimo);
      const { razoes, detalhes } = await medirNaJanela(page, escopo, agora);
      // a página não pode ter rolado entre a leitura das posições e a captura
      // (o roteador rola sozinho às vezes): se rolou, mede de novo
      const depois = await unidadesDe(escopo, c.modo, c.minimo);
      if (
        JSON.stringify(depois.map((u) => u.rects)) !== JSON.stringify(agora.map((u) => u.rects))
      ) {
        rolou++;
        expect(rolou, `a página não para de rolar em ${c.seletor}`).toBeLessThan(5);
        continue;
      }
      razoes.forEach((r, k) => {
        if (medidos.has(k) || r === null) return;
        medidos.add(k);
        pior = Math.min(pior, r);
        if (r < agora[k].minimo)
          falhas.push(`"${agora[k].nome}" ${r.toFixed(2)}:1 (mínimo ${agora[k].minimo})`);
      });
      // a pendente continua sem medida com ela no meio da janela: tenta de novo
      // (a rolagem pode não ter assentado) e, na terceira vez, reprova com o
      // motivo: coberta por algo de fora do bloco, ou sem caber na janela.
      // Nunca pula em silêncio.
      if (!medidos.has(pendente) && (tentativas[pendente] = (tentativas[pendente] ?? 0) + 1) < 3)
        continue;
      if (!medidos.has(pendente)) {
        const motivo = motivoSemMedida(agora[pendente]?.nome ?? "?", detalhes[pendente]);
        falhas.push(motivo);
        semMedida.push(motivo);
        medidos.add(pendente);
      }
    }
    expect(medidos.size, `${c.seletor} #${i}: ${medidos.size} de ${total} medidos`).toBe(total);
    expect(total, `${c.seletor} #${i}: nenhum texto`).toBeGreaterThan(0);
  }
  return { pior, falhas, semMedida };
}

// desktop e celular: o srcSet do hero escolhe outra foto (e outro recorte) em
// tela menor ou com DPR alto, então cada tamanho tem a sua medida registrada
const TAMANHOS = [
  { nome: "desktop", width: 1280, height: 900, deviceScaleFactor: 1, celular: false },
  { nome: "celular", width: 390, height: 844, deviceScaleFactor: 3, celular: true },
] as const;
const TEMAS = ["light", "dark"] as const;

// a matriz é o contrato do job de CI: encolher um eixo (tirar o celular, um
// tema ou todos os blocos) reprova aqui, e o CI exige que todo teste listado rode
test("a matriz mede desktop e celular, claro e escuro, com blocos registrados", () => {
  // os objetos inteiros: um "desktop" com viewport de celular, ou um "celular"
  // sem DPR 3 e sem isMobile, tiraria a cobertura do eixo com o nome intacto
  expect(TAMANHOS).toEqual([
    { nome: "desktop", width: 1280, height: 900, deviceScaleFactor: 1, celular: false },
    { nome: "celular", width: 390, height: 844, deviceScaleFactor: 3, celular: true },
  ]);
  expect([...TEMAS]).toEqual(["light", "dark"]);
  // prazo próprio só para mais: nunca abaixo do padrão de 30 s
  expect(
    CONFERIDOS_NA_TELA.filter((c) => c.prazoMs !== undefined && c.prazoMs < 30_000).map(
      (c) => c.seletor,
    ),
  ).toEqual([]);
  // a ferramenta de registro (A_REGISTRAR, com o modo de usar em contraste-na-tela.ts) fica vazia
  // entre um registro e outro: uma entrada que já tem registro é caso morto, mede por nada a cada
  // rodada do CI. Usá-la não exige mexer aqui; esquecer dela depois de registrar reprova
  const registrados = new Set(CONFERIDOS_NA_TELA.map((c) => `${c.modo} ${c.pagina} ${c.seletor}`));
  expect(
    A_REGISTRAR.filter((c) => registrados.has(`${c.modo} ${c.pagina} ${c.seletor}`)).map(
      (c) => c.seletor,
    ),
    "já registrado em CONFERIDOS_NA_TELA: tire de A_REGISTRAR",
  ).toEqual([]);
  // e as conferências registradas: tirar uma (a contagem do CI cairia junto)
  // reprova aqui; pôr uma nova pede atualizar esta lista
  expect(CONFERIDOS_NA_TELA.map((c) => `${c.modo} ${c.pagina} ${c.seletor}`).sort()).toEqual(
    [
      'bloco / [data-conferido="home-hero"]',
      'bloco / [data-conferido="home-hero"]',
      'bloco / [data-conferido="home-hero"]',
      'bloco / [data-conferido="home-segmento"]',
      'bloco /contato [data-conferido="contato-hero"]',
      'bloco /faq [data-conferido="faq-final"]',
      'bloco /funcionalidades [data-conferido="funcionalidades-hero"]',
      'bloco /planos [data-conferido="planos-hero"]',
      'bloco /sobre [data-conferido="sobre-hero"]',
      "elemento / ul[aria-label='Buscas populares'] a",
      "elemento /faq [data-conferido='faq-final'] a:has-text('Falar com Consultor')",
      "elemento /faq div.bg-primary-foreground\\/10",
      "elemento /faq footer ul a, footer a[href^='mailto:'], footer a[href^='https://wa.me/']",
      "elemento /funcionalidades [data-conferido='funcionalidades-hero'] a:has-text('Testar grátis')",
    ].sort(),
  );
  // o rodapé é medido com o cartão da Sofia fechado e com folga embaixo, no registro e na conferência:
  // sem isso o valor não vale (o cartão cobre a coluna da direita, e o rodapé não chega ao meio da
  // janela). Vale para a entrada a registrar também: medir sem o preparo gravaria um "pior" errado
  const doRodape = [...A_REGISTRAR, ...CONFERIDOS_NA_TELA].filter((c) => ehDoRodape(c.seletor));
  expect(doRodape.length, "a conferência do rodapé existe").toBeGreaterThan(0);
  expect(
    doRodape.filter((c) => c.fimDaPagina !== true).map((c) => c.seletor),
    "rodapé sem fimDaPagina: true",
  ).toEqual([]);
  // e o aviso de cookies: texto (bloco) e botões (elemento, com hover)
  expect(AVISO.map((a) => `${a.modo} ${a.seletor}`)).toEqual([
    "bloco section[aria-label='Aviso de cookies']",
    "elemento section[aria-label='Aviso de cookies'] button",
  ]);
});

// Escolha de cookies de quem já respondeu o aviso (só os essenciais), gravada
// como src/lib/conta/consentimento.ts grava (gravarConsentimento): o aviso fixo no
// rodapé cobria as buscas do hero no celular. Se a chave ou o formato mudarem,
// o aviso volta a abrir e o teste reprova logo depois de carregar a página.
const CHAVE_CONSENTIMENTO = "brizu-consentimento-v1";
const AVISO_DE_COOKIES = "section[aria-label='Aviso de cookies']";

type Tamanho = (typeof TAMANHOS)[number];
type Tema = (typeof TEMAS)[number];

/** Contexto do tamanho e do tema pedidos; `escolheuCookies` = visitante que já respondeu. */
async function abrir(
  browser: Browser,
  t: Tamanho,
  tema: Tema,
  { escolheuCookies }: { escolheuCookies: boolean },
) {
  // contexto criado à mão: baseURL, idioma e fuso do config vão explícitos
  const uso = test.info().project.use;
  const baseURL = uso.baseURL ?? process.env.E2E_BASE_URL;
  expect(baseURL, "defina use.baseURL ou E2E_BASE_URL").toBeTruthy();
  const ctx = await browser.newContext({
    baseURL,
    locale: uso.locale,
    timezoneId: uso.timezoneId,
    viewport: { width: t.width, height: t.height },
    deviceScaleFactor: t.deviceScaleFactor,
    isMobile: t.celular,
    hasTouch: t.celular,
  });
  await ctx.addInitScript(
    ({ tema, chave, escolheu }) => {
      try {
        localStorage.setItem("vite-ui-theme", tema);
        if (escolheu)
          localStorage.setItem(
            chave,
            JSON.stringify({ valor: "recusado", versao: 1, em: Date.now() }),
          );
        else localStorage.removeItem(chave);
      } catch {
        /* sem localStorage */
      }
    },
    { tema, chave: CHAVE_CONSENTIMENTO, escolheu: escolheuCookies },
  );
  return ctx;
}

/** Carrega a página no tema pedido, sem transição, animação nem rolagem suave. */
async function carregar(page: Page, pagina: string, seletor: string, tema: Tema, tela?: number) {
  await page.goto(pagina, { waitUntil: "domcontentloaded" });
  await page.locator(seletor).first().waitFor({ timeout: 90_000 });
  // o tema pedido foi aplicado mesmo (o escuro vem de :root[data-theme="dark"])
  await expect(page.locator("html")).toHaveAttribute("data-theme", tema);
  // o carrossel da home troca sozinho: parado, e na tela pedida, antes de medir
  const botao = page.locator(seletor).locator("[data-tocar]");
  if (await botao.count()) {
    // antes da hidratação o clique se perde: repete até o botão dizer que parou
    await expect(async () => {
      if ((await botao.getAttribute("aria-label")) === "Pausar o carrossel") await botao.click();
      await expect(botao).toHaveAttribute("aria-label", "Tocar o carrossel", { timeout: 500 });
    }).toPass();
    if (tela) {
      const ponto = page.getByRole("button", { name: `Ir para o destaque ${tela}` });
      await ponto.click();
      await expect(ponto).toHaveAttribute("aria-current", "true");
    }
    await page.waitForFunction(
      (s) => [...document.querySelectorAll<HTMLImageElement>(`${s} img`)].every((i) => i.complete),
      seletor,
    );
  }
  // hover e captura no estado final
  await page.addStyleTag({
    content:
      "html{scroll-behavior:auto!important}*,*::before,*::after{transition:none!important;animation:none!important}",
  });
}

for (const t of TAMANHOS)
  for (const tema of TEMAS)
    for (const c of CONFERIDOS_NA_TELA) {
      const qual = c.tela ? `, tela ${c.tela}` : "";
      test(`${t.nome}, ${tema}: ${c.modo} ${c.seletor} em ${c.pagina}${qual}`, async ({
        browser,
      }) => {
        if (c.prazoMs !== undefined) test.setTimeout(c.prazoMs);
        const ctx = await abrir(browser, t, tema, { escolheuCookies: true });
        const page = await ctx.newPage();
        try {
          await carregar(page, c.pagina, c.seletor, tema, c.tela);
          // a página como fica depois da escolha: o aviso não abre (se abrir,
          // a gravação da escolha deixou de valer e cobriria o bloco)
          await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
          await page.waitForTimeout(300);
          await expect(page.locator(AVISO_DE_COOKIES), "o aviso de cookies abriu").toHaveCount(0);
          if (c.fimDaPagina) await prepararFimDaPagina(page);
          const { pior, falhas } = await conferir(page, c);
          const registrada = c.medidas[t.nome][tema === "light" ? "claro" : "escuro"];
          // a foto que o navegador escolheu entra na mensagem
          const fotos = await page.evaluate(() =>
            [...document.images].map((i) => i.currentSrc.split("/").pop()).filter(Boolean),
          );
          expect(falhas, `${c.seletor} (${fotos.join(", ")})`).toEqual([]);
          expect(
            Math.abs(pior - registrada),
            `medido ${pior.toFixed(2)}, registrado ${registrada}`,
          ).toBeLessThan(0.5);
        } finally {
          await ctx.close();
        }
      });
    }

/**
 * O cartão da Sofia convida sozinho 5 s depois do carregamento, em tela com espaço (≥ 640 px), e
 * cobre a coluna da direita do rodapé. Espera passar o convite, fecha pelo botão que a pessoa usa
 * (o que também marca que ela decidiu: não reabre) e afirma que fechou, nos dois tamanhos.
 */
async function fecharCartaoDaSofia(page: Page) {
  const cartao = page.locator("#cartao-da-sofia");
  if ((page.viewportSize()?.width ?? 0) >= 640) {
    // espera ele abrir (não adivinha o tempo): só então fecha
    await cartao.waitFor({ state: "visible", timeout: 15_000 });
    await page.getByRole("button", { name: "Fechar aviso de suporte" }).click();
  } else {
    // em tela estreita o convite nunca abre: dá o tempo dele passar e afirma que não abriu
    await page.waitForTimeout(6_000);
  }
  await expect(cartao, "o cartão da Sofia fechou").toHaveCount(0);
}

/**
 * Elemento no fim da página (`fimDaPagina`, o rodapé): fecha o cartão da Sofia e dá folga embaixo. O
 * rodapé é o fim da página: sem folga ele nunca chega ao meio da janela, e os botões fixos do pé
 * (WhatsApp, Sofia) cobrem os links de baixo. A folga só existe na medida, depois do carregamento, e
 * o registro e a conferência de toda rodada a usam igual: o valor registrado vale para essa conta.
 * Cada caso abre contexto e página novos (`abrir`): a folga não se acumula de um caso para outro.
 */
async function prepararFimDaPagina(page: Page) {
  await fecharCartaoDaSofia(page);
  await page.addStyleTag({ content: "body{padding-bottom:70vh!important}" });
}

// Medidas a registrar (A_REGISTRAR): só medem e imprimem o pior valor, sem asserção sobre ele. O
// log tem uma linha por caso ("A_REGISTRAR <página> <seletor> <tamanho> <tema>: pior N,NN") e o
// mesmo texto vai como anotação "medida" do teste (relatório). Sem registro, nada reprova por valor:
// é um estado de passagem, até a entrada ganhar os quatro valores e ir para CONFERIDOS_NA_TELA.
// A lista fica vazia entre um registro e outro (nenhum caso morto no CI).

/**
 * O que a inspeção vê de cada elemento do seletor, um a um, do jeito que `conferir` o põe na
 * janela (rolado para o meio, com o ponteiro em cima) e pela MESMA função (`inspecionar`): se está
 * sem caixa de texto, fora da janela ou coberto (e por quem, com a pilha no ponto). Vai no log e na
 * mensagem de erro de uma medida a registrar, para a causa aparecer na própria rodada em que falha.
 */
async function diagnosticar(page: Page, c: Alvo) {
  const escopos = page.locator(c.seletor);
  const n = await escopos.count();
  const linhas: string[] = [];
  for (let i = 0; i < n; i++) {
    const escopo = escopos.nth(i);
    await escopo.evaluate((el) =>
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }),
    );
    const hover = await escopo.hover({ timeout: 5_000 }).then(
      () => "",
      (e: Error) => ` [hover falhou: ${e.message.split("\n")[0]}]`,
    );
    await imagensCarregadas(page);
    const unidades = await unidadesDe(escopo, c.modo, c.minimo);
    const { detalhes } = await inspecionarNaJanela(page, escopo, unidades);
    const vistas = detalhes.map((d, k) =>
      d.coberta || d.semCaixa || !d.cabe || d.amostras === 0
        ? motivoSemMedida(unidades[k].nome, d)
        : `"${unidades[k].nome}" ok (${d.caixa}, ${d.foraN} na folga)`,
    );
    linhas.push(`#${i} ${vistas.join("; ")}${hover}`);
  }
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  return `casou ${n}: ${linhas.join(" | ")}`;
}

for (const t of TAMANHOS)
  for (const tema of TEMAS)
    for (const c of A_REGISTRAR) {
      test(`${t.nome}, ${tema}: a registrar ${c.seletor} em ${c.pagina}`, async ({ browser }) => {
        test.setTimeout(180_000);
        const ctx = await abrir(browser, t, tema, { escolheuCookies: true });
        const page = await ctx.newPage();
        try {
          await carregar(page, c.pagina, c.seletor, tema);
          await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
          await page.waitForTimeout(300);
          await expect(page.locator(AVISO_DE_COOKIES), "o aviso de cookies abriu").toHaveCount(0);
          if (c.fimDaPagina) await prepararFimDaPagina(page);
          const diagnostico = await diagnosticar(page, c);
          console.log(`A_REGISTRAR_DIAGNOSTICO ${c.pagina} ${t.nome} ${tema}: ${diagnostico}`);
          let medida: Awaited<ReturnType<typeof conferir>>;
          try {
            medida = await conferir(page, c);
          } catch (e) {
            throw new Error(`${(e as Error).message}\nDiagnóstico: ${diagnostico}`, { cause: e });
          }
          const { pior, falhas, semMedida } = medida;
          // abaixo do mínimo é o que se quer ver no log; medida impossível (coberto, fora da janela)
          // não é medida: reprova, para a linha impressa valer como número de verdade
          for (const f of semMedida)
            console.log(`A_REGISTRAR_NAO_MEDIDO ${c.pagina} ${t.nome} ${tema}: ${f}`);
          expect(
            semMedida.length,
            `${c.seletor}: ${semMedida.length} elemento(s) sem medida:\n${semMedida.join("\n")}\nDiagnóstico: ${diagnostico}`,
          ).toBe(0);
          expect(Number.isFinite(pior), `${c.seletor}: nenhuma medida. ${diagnostico}`).toBe(true);
          const linha =
            `A_REGISTRAR ${c.pagina} ${c.seletor} ${t.nome} ${tema === "light" ? "claro" : "escuro"}: ` +
            `pior ${pior.toFixed(2)} (mínimo ${c.minimo})` +
            (falhas.length ? ` ABAIXO DO MÍNIMO: ${falhas.join("; ")}` : "");
          console.log(linha);
          test.info().annotations.push({ type: "medida", description: linha });
        } finally {
          await ctx.close();
        }
      });
    }

// O aviso de cookies tem conferência própria (texto e botões, com hover), com
// ele aberto sobre a home: translúcido (bg-background/85–95 com desfoque) sobre o
// hero escuro, o fundo real não sai do código. Só o mínimo (4,5 no texto comum):
// o que fica atrás muda com a página e com a rolagem.
const AVISO: Alvo[] = [
  { seletor: AVISO_DE_COOKIES, modo: "bloco" },
  { seletor: `${AVISO_DE_COOKIES} button`, modo: "elemento", minimo: 4.5 },
];
for (const t of TAMANHOS)
  for (const tema of TEMAS)
    for (const a of AVISO) {
      test(`${t.nome}, ${tema}: aviso de cookies (${a.modo}) em /`, async ({ browser }) => {
        const ctx = await abrir(browser, t, tema, { escolheuCookies: false });
        const page = await ctx.newPage();
        try {
          await carregar(page, "/", AVISO_DE_COOKIES, tema);
          const { pior, falhas } = await conferir(page, a, { camada: false });
          expect(falhas, `${a.seletor} (pior ${pior.toFixed(2)}:1)`).toEqual([]);
        } finally {
          await ctx.close();
        }
      });
    }

// Regressões da detecção de cobertura (só de FORA do bloco; o de dentro já é
// o fundo real no pixel medido): no bloco final do FAQ, cada caso põe algo de
// fora por cima da primeira linha do título e exige que a conferência reprove
// com o seletor de quem cobre, em vez de medir a cobertura como se fosse fundo.
const COBERTURAS = [
  // canto da linha, faixa de 1 px no meio (semitransparente, sem ponteiro),
  // ::after de um elemento solto e imagem de z 50
  { caso: "canto", espera: /coberto por div#cobertura-canto/ },
  { caso: "faixa", espera: /coberto por div#cobertura-faixa/ },
  { caso: "pseudo-fora", espera: /coberto por span#dono-do-pseudo/ },
  { caso: "img-fora", espera: /coberto por img#img-por-cima/ },
  // o aviso de cookies aberto e esticado sobre a janela toda (o caso real
  // que derrubou o CI, sem a saída de rolar para longe dele)
  { caso: "aviso", espera: /coberto por section\[aria-label='Aviso de cookies'\]/ },
] as const;
const FAQ_FINAL = CONFERIDOS_NA_TELA.find((c) => c.seletor === '[data-conferido="faq-final"]')!;

// G6 item 9: o fundo do /planos é escolhido por tela (art direction no <picture>):
// 320 px no celular, 960 ou a original no desktop. Contraste medido com a foto certa
// e prova de que o celular não volta a baixar a original de ~200 KB.
for (const t of TAMANHOS)
  test(`${t.nome}: fundo do /planos usa a imagem da tela`, async ({ browser }) => {
    const ctx = await abrir(browser, t, "light", { escolheuCookies: true });
    const page = await ctx.newPage();
    try {
      await carregar(page, "/planos", '[data-conferido="planos-hero"]', "light");
      const img = page.locator('[data-conferido="planos-hero"] picture img');
      await expect
        .poll(() => img.evaluate((i: HTMLImageElement) => i.currentSrc.split("/").pop() ?? ""))
        .toMatch(t.celular ? /^planos-hero-320\.webp$/ : /^planos-hero(?:-960)?\.webp$/);
    } finally {
      await ctx.close();
    }
  });

for (const t of TAMANHOS)
  for (const { caso, espera } of COBERTURAS)
    test(`${t.nome}: cobertura de fora "${caso}" reprova com o seletor`, async ({ browser }) => {
      const ctx = await abrir(browser, t, "light", { escolheuCookies: caso !== "aviso" });
      const page = await ctx.newPage();
      try {
        await carregar(page, FAQ_FINAL.pagina, FAQ_FINAL.seletor, "light");
        // a hidratação do React pode recriar nós: injeta com a página assentada
        await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
        await page.waitForTimeout(500);
        // a primeira linha do título no meio da janela, antes de cobrir
        await page
          .locator(`${FAQ_FINAL.seletor} h2`)
          .evaluate((h) => h.scrollIntoView({ block: "center", behavior: "instant" }));
        if (caso === "aviso") {
          await page.locator(AVISO_DE_COOKIES).waitFor({ timeout: 30_000 });
          await page.addStyleTag({ content: `${AVISO_DE_COOKIES}{top:0!important}` });
        } else
          await page.evaluate((caso) => {
            const bloco = document.querySelector('[data-conferido="faq-final"]')!;
            const r = document.createRange();
            r.selectNodeContents(bloco.querySelector("h2")!);
            const q = r.getClientRects()[0];
            const [x, y] = [q.left + scrollX, q.top + scrollY];
            const solto = (el: HTMLElement, id: string, css: string) => {
              el.id = id;
              el.style.cssText = `position:absolute;z-index:99999;pointer-events:none;${css}`;
              document.body.appendChild(el);
            };
            if (caso === "canto")
              solto(
                document.createElement("div"),
                "cobertura-canto",
                `background:#fff;left:${x}px;top:${y}px;width:8px;height:6px`,
              );
            else if (caso === "faixa")
              solto(
                document.createElement("div"),
                "cobertura-faixa",
                `background:rgba(255,255,255,.3);left:${x + q.width * 0.3}px;top:${y + q.height * 0.35}px;width:1px;height:4px`,
              );
            else if (caso === "pseudo-fora") {
              const st = document.createElement("style");
              st.textContent =
                '#dono-do-pseudo::after{content:"";position:absolute;left:0;top:0;width:8px;height:6px;background:#fff;z-index:99999;pointer-events:none}';
              document.head.appendChild(st);
              solto(
                document.createElement("span"),
                "dono-do-pseudo",
                `left:${x}px;top:${y}px;width:0;height:0`,
              );
            } else {
              const img = document.createElement("img");
              img.alt = "";
              img.src =
                "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10'%3E%3Crect width='10' height='10' fill='white'/%3E%3C/svg%3E";
              solto(
                img,
                "img-por-cima",
                `left:${x + q.width * 0.5}px;top:${y}px;width:10px;height:${q.height}px;z-index:50`,
              );
            }
          }, caso);
        // a cobertura continua no DOM antes e depois da medição (se sumir, a
        // falha diz isso, e não "não detectada")
        const injetada = {
          canto: "#cobertura-canto",
          faixa: "#cobertura-faixa",
          "pseudo-fora": "#dono-do-pseudo",
          "img-fora": "#img-por-cima",
          aviso: AVISO_DE_COOKIES,
        }[caso];
        await expect(page.locator(injetada), "cobertura injetada").toHaveCount(1);
        const { falhas } = await conferir(page, FAQ_FINAL);
        await expect(page.locator(injetada), "cobertura sumiu na medição").toHaveCount(1);
        expect(falhas.join("\n"), `cobertura "${caso}" não detectada`).toMatch(espera);
      } finally {
        await ctx.close();
      }
    });
