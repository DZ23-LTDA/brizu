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

    const medirDe = (alvo: HTMLElement) => {
      const cs = getComputedStyle(alvo);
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
      const nome = (alvo.getAttribute("aria-label") || alvo.textContent || "")
        .trim()
        .replace(/\s+/g, " ");
      return {
        alvo: `${alvo.tagName.toLowerCase()} "${nome.slice(0, 40)}"`,
        outline: {
          estilo: cs.outlineStyle,
          largura: px(cs.outlineWidth),
          deslocamento: px(cs.outlineOffset),
          cor: rgba(cs.outlineColor),
        },
        sombras,
        fundoAoRedor: fundoDe(alvo, false),
        fundoDoElemento: fundoDe(alvo, true),
      };
    };
    const temIndicador = (m: ReturnType<typeof medirDe>) =>
      (m.outline.estilo !== "none" &&
        m.outline.estilo !== "hidden" &&
        m.outline.largura > 0 &&
        m.outline.cor[3] > 0) ||
      m.sombras.some((s) => s.espalhamento > 0 && s.desfoque <= 1 && s.cor[3] > 0);

    const propria = medirDe(el);
    // campo sem desenho próprio (o rótulo ou a caixa em volta é que ganha o anel por :focus-within):
    // o indicador é o do contêiner mais próximo que o tem, medido do mesmo jeito (3:1 e 2 px)
    if (!temIndicador(propria)) {
      let p = el.parentElement;
      for (let n = 0; p && n < 4; n += 1, p = p.parentElement) {
        if (!p.matches(":focus-within")) continue;
        const m = medirDe(p);
        if (temIndicador(m)) {
          return {
            ...m,
            alvo: `${propria.alvo} (indicador no contêiner ${p.tagName.toLowerCase()})`,
          };
        }
      }
    }
    return propria;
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

type Parada = {
  chave: string;
  dentro: boolean;
  temNome: boolean;
  repetida: boolean;
  /** onde a parada está na tela (para a ordem do foco) e se uma barra fixa a cobre inteira */
  topo: number;
  encoberto: boolean;
  /** input de data ou hora: o Tab o visita mais de uma vez (um segmento por vez) */
  segmentado: boolean;
};

/** o nome acessível "de bolso" do elemento com foco: rótulo ARIA, rótulo de campo, texto ou título */
async function lerParada(page: Page, dialogo: Locator | null): Promise<Parada> {
  const caixa = dialogo ? await dialogo.elementHandle() : null;
  return page.evaluate((raiz) => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) {
      return {
        chave: "(corpo)",
        dentro: false,
        temNome: false,
        repetida: false,
        topo: 0,
        encoberto: false,
        segmentado: false,
      };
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
      topo: Math.round(r.top + window.scrollY),
      // encoberto = algo que não é o controle nem parte dele, preso à tela (fixo ou sticky), PINTA por
      // cima do centro do controle (WCAG 2.4.11). Quem decide é o desenho (elementFromPoint), não a
      // geometria: o link "Pular para o conteúdo" fica sob o cabeçalho fixo na geometria, mas tem
      // z-index maior e aparece por cima
      encoberto: (() => {
        if (r.width <= 0 || r.height <= 0) return false;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) return false;
        const acima = document.elementFromPoint(cx, cy);
        if (!acima || acima === el || el.contains(acima) || acima.contains(el)) return false;
        for (let p: Element | null = acima; p; p = p.parentElement) {
          const pos = getComputedStyle(p).position;
          if (pos === "fixed" || pos === "sticky") return true;
        }
        return false;
      })(),
      // campo de data e hora: o Tab passa pelos segmentos (dia, mês, ano) do MESMO elemento
      segmentado:
        el instanceof HTMLInputElement &&
        ["date", "time", "datetime-local", "month", "week"].includes(el.type),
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

/**
 * Tab pela PÁGINA inteira (do topo até o foco sair dela ou voltar a um controle já visto) e reprova: parada sem nome acessível, sem foco visível (3:1 e 2 px),
 * encoberta por barra fixa, armadilha (o Tab não sai do mesmo controle) e ordem que volta demais
 * (mais de 3 saltos de mais de 400 px para cima, fora a volta ao topo). O teto de paradas é o maior
 * entre `maximo` e o número de controles focáveis visíveis da página + 5 (limitado a 150); se o
 * passeio gasta o teto sem chegar ao fim, REPROVA: nunca declara a página percorrida sem ter
 * chegado ao fim da sequência. Limites conhecidos: o fundo do contraste compõe só background-color (foto e gradiente do hero não entram; medir por pixels fica para depois); o conteúdo DENTRO de um iframe não é percorrido.
 */
export async function passeioDaPagina(
  page: Page,
  rotulo: string,
  {
    maximo = 45,
    parcial,
  }: {
    maximo?: number;
    /**
     * Passeio EXPLÍCITO e limitado: só as primeiras `paradas`, sem exigir o fim da sequência nem a
     * regra de saltos para cima. Cada parada continua conferida (nome, foco visível, encoberto).
     * `motivo` é obrigatório e aparece no relatório: é lacuna registrada, nunca silêncio.
     */
    parcial?: { paradas: number; motivo: string };
  } = {},
): Promise<{ paradas: number }> {
  const problemas: string[] = [];
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
    (window as unknown as { __passeio?: WeakSet<Element> }).__passeio = new WeakSet<Element>();
  });
  const focaveis = await page.evaluate(
    () =>
      [
        ...document.querySelectorAll<HTMLElement>(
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
  // o parcial conta PARADAS (as visitas seguidas ao mesmo input de data gastam Tab sem virar parada): o
  // limite de Tabs é só de segurança (4x; cada input segmentado gasta até 8) e o laço para ao cumprir as
  // paradas prometidas; se o limite estourar, o relatório diz "teto"
  const teto = parcial ? parcial.paradas * 4 : Math.min(150, Math.max(maximo, focaveis + 5));
  let fim = "teto";
  let anterior: Parada | null = null;
  let paradas = 0;
  let saltosParaCima = 0;
  let terminou = false;
  let visitasSeguidas = 0;
  let primeira = "";
  for (let i = 0; i < teto; i += 1) {
    if (parcial && paradas >= parcial.paradas) {
      terminou = true;
      fim = "paradas prometidas cumpridas";
      break;
    }
    await page.keyboard.press("Tab");
    const parada = await lerParada(page, null);
    // o foco saiu da página (corpo): fim da sequência
    if (parada.chave === "(corpo)") {
      terminou = true;
      fim = `o foco saiu da página (corpo) após ${paradas} paradas; última: ${anterior?.chave ?? "-"}`;
      break;
    }
    if (parada.repetida) {
      const mesma = !!anterior && anterior.chave === parada.chave;
      // input nativo de data e hora: cada Tab anda um segmento (dia, mês, ano, e o botão do calendário)
      // dentro do MESMO elemento; só é armadilha se passar de 8 visitas seguidas
      if (mesma && parada.segmentado && visitasSeguidas < 8) {
        visitasSeguidas += 1;
        continue;
      }
      fim = `repetição de ${parada.chave} após ${paradas} paradas; anterior: ${anterior?.chave ?? "-"}`;
      if (mesma) problemas.push(`armadilha: o Tab não sai de ${parada.chave}`);
      // o fim normal é a volta ao PRIMEIRO controle; voltar a qualquer outro já visto é ciclo (A→B→C→B)
      else if (parada.chave !== primeira) {
        problemas.push(
          `ciclo: o Tab voltou a ${parada.chave}, que não é o primeiro controle (${primeira})`,
        );
      }
      // a volta ao primeiro controle só é o fim normal depois de cobrir ao menos metade dos focáveis da
      // página (a folga cobre grupos de rádio e conteúdo recolhido); antes disso é ciclo A→B→C→A
      else if (!parcial && paradas < Math.floor(focaveis / 2)) {
        problemas.push(
          `ciclo: o Tab voltou ao primeiro controle após só ${paradas} de ${focaveis} controles focáveis`,
        );
      }
      terminou = true;
      break;
    }
    visitasSeguidas = 0;
    paradas += 1;
    if (paradas === 1) primeira = parada.chave;
    if (!parada.temNome) problemas.push(`parada sem nome acessível: ${parada.chave}`);
    if (parada.encoberto) problemas.push(`foco encoberto por barra fixa: ${parada.chave}`);
    if (anterior && parada.topo < anterior.topo - 400) saltosParaCima += 1;
    const medida = await medirFocoAtual(page);
    if (medida) {
      const av = avaliarFoco(medida);
      if (!av.ok) problemas.push(`foco invisível em ${medida.alvo}: ${av.motivo}`);
    }
    anterior = parada;
  }
  if (parcial) {
    if (paradas < parcial.paradas) {
      problemas.push(
        `o passeio parcial acabou com ${paradas} de ${parcial.paradas} paradas (${fim}): a cobertura prometida não foi feita`,
      );
    }
    console.log(
      `${rotulo}: passeio PARCIAL de ${parcial.paradas} paradas (${paradas} feitas; fim: ${fim}). ${parcial.motivo}`,
    );
  } else if (!terminou) {
    problemas.push(
      `o passeio gastou o teto de ${teto} paradas sem chegar ao fim (${focaveis} controles focáveis)`,
    );
  }
  if (!parcial && saltosParaCima > 3) {
    problemas.push(`a ordem do foco volta para cima ${saltosParaCima} vezes (mais de 3)`);
  }
  // medida para ajustar o limiar do critério de ciclo na qa/: fração dos focáveis do DOM que o Tab alcançou
  console.log(
    `COBERTURA-TAB ${rotulo}: ${paradas}/${focaveis} focáveis (${Math.round((100 * paradas) / Math.max(focaveis, 1))}%)${parcial ? " [parcial]" : ""}`,
  );
  expect(paradas, `${rotulo}: a página não tem parada de teclado`).toBeGreaterThan(0);
  expect(problemas, `${rotulo}: problemas de teclado e foco`).toEqual([]);
  return { paradas };
}
