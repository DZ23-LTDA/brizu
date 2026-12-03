import { expect, test, type Locator, type Page } from "@playwright/test";

import { CONFERIDOS_NA_TELA, type Conferido } from "../support/contraste-na-tela";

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
  return page.evaluate(
    async ({ b64, unidades }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const luz = ([r, g, b]: number[]) => {
        const f = (x: number) => {
          const v = x / 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const naJanela = (u: (typeof unidades)[number]) =>
        u.rects.every(
          (q) => q.x >= 0 && q.y >= 0 && q.x + q.width <= c.width && q.y + q.height <= c.height,
        );
      return unidades.map((u) => {
        if (!naJanela(u) || u.rects.length === 0) return null;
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
        let pior = Infinity;
        let amostras = 0;
        const [tr, tg, tb, ta] = u.cor;
        for (const q of u.rects)
          for (let y = q.y; y < q.y + q.height; y += 2)
            for (let x = q.x; x < q.x + q.width; x += 2) {
              if (!dentro(x, y)) continue;
              const d = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
              const fundo = [d[0], d[1], d[2]];
              const texto = [tr, tg, tb].map((v, i) => (ta / 255) * v + (1 - ta / 255) * fundo[i]);
              const [a, b] = [luz(texto), luz(fundo)].sort((p, s) => s - p);
              pior = Math.min(pior, (a + 0.05) / (b + 0.05));
              amostras++;
            }
        return amostras ? pior : null;
      });
    },
    { b64: png, unidades },
  );
}

/** Pior razão e as unidades abaixo do mínimo, em todos os escopos da entrada. */
async function conferir(page: Page, c: Conferido) {
  const escopos = page.locator(c.seletor);
  const n = await escopos.count();
  expect(n, `nada casou com ${c.seletor}`).toBeGreaterThan(0);
  let pior = Infinity;
  const falhas: string[] = [];
  for (let i = 0; i < n; i++) {
    const escopo = escopos.nth(i);
    // no modo bloco, o seletor é o próprio elemento da camada de foto/textura
    // (fundo-imagem dele, em ::before/::after ou num filho absolute com foto):
    // assim todo texto sobre ela, inclusive um que entre depois, é medido
    if (c.modo === "bloco")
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
      const razoes = await medirNaJanela(page, escopo, agora);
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
      // (a rolagem pode não ter assentado) e, na terceira vez, não cabe nela
      if (!medidos.has(pendente) && (tentativas[pendente] = (tentativas[pendente] ?? 0) + 1) < 3)
        continue;
      if (!medidos.has(pendente)) {
        falhas.push(`"${agora[pendente]?.nome}" não cabe na janela para medir`);
        medidos.add(pendente);
      }
    }
    expect(medidos.size, `${c.seletor} #${i}: ${medidos.size} de ${total} medidos`).toBe(total);
    expect(total, `${c.seletor} #${i}: nenhum texto`).toBeGreaterThan(0);
  }
  return { pior, falhas };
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
  // e as conferências registradas: tirar uma (a contagem do CI cairia junto)
  // reprova aqui; pôr uma nova pede atualizar esta lista
  expect(CONFERIDOS_NA_TELA.map((c) => `${c.modo} ${c.pagina} ${c.seletor}`).sort()).toEqual(
    [
      'bloco / [data-conferido="home-hero"]',
      'bloco / [data-conferido="home-segmento"]',
      'bloco /contato [data-conferido="contato-hero"]',
      'bloco /faq [data-conferido="faq-final"]',
      'bloco /funcionalidades [data-conferido="funcionalidades-hero"]',
      'bloco /planos [data-conferido="planos-hero"]',
      'bloco /sobre [data-conferido="sobre-hero"]',
      "elemento / ul[aria-label='Buscas populares'] a",
      "elemento /faq a:has-text('Falar com Consultor')",
      "elemento /faq div.bg-primary-foreground\\/10",
    ].sort(),
  );
});

for (const t of TAMANHOS)
  for (const tema of TEMAS)
    for (const c of CONFERIDOS_NA_TELA) {
      test(`${t.nome}, ${tema}: ${c.modo} ${c.seletor} em ${c.pagina}`, async ({ browser }) => {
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
        await ctx.addInitScript((v) => {
          try {
            localStorage.setItem("vite-ui-theme", v);
          } catch {
            /* sem localStorage */
          }
        }, tema);
        const page = await ctx.newPage();
        try {
          await page.goto(c.pagina, { waitUntil: "domcontentloaded" });
          await page.locator(c.seletor).first().waitFor({ timeout: 90_000 });
          // o tema pedido foi aplicado mesmo (o escuro vem de :root[data-theme="dark"])
          await expect(page.locator("html")).toHaveAttribute("data-theme", tema);
          // sem transição, animação nem rolagem suave: hover e captura no estado final
          await page.addStyleTag({
            content:
              "html{scroll-behavior:auto!important}*,*::before,*::after{transition:none!important;animation:none!important}",
          });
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
