import { test, expect, type Browser, type Page } from "@playwright/test";

import {
  FOLGA_MINIMA,
  blocosDaPrimeiraTela,
  medirFolgaDoH1,
  registroDaFolga,
  type FolgaDoH1,
} from "../support/fontes-reserva";

/**
 * CLS das páginas públicas: até a Inter e a Sora ficarem prontas, o texto pinta
 * nas reservas "Inter Fallback" e "Sora Fallback" (styles.css: a Arial do
 * aparelho; no Linux, "… Fallback Liberation", com a Liberation Sans; as duas
 * ajustadas às medidas de cada fonte). Aqui, no
 * navegador e contra o artefato de produção (CI: job contraste-e2e, Linux, com
 * a Liberation Sans do `playwright install --with-deps`), cada página é aberta
 * duas vezes: com as fontes da marca e com os arquivos delas bloqueados, que é
 * o caminho real de quem ainda não as baixou (a pilha já vem escrita por
 * extenso nas classes `font-display`, então trocar variável não bastaria). Se
 * as linhas da primeira tela mudarem entre as duas, a troca da fonte empurra a
 * tela (foi o salto de 0,045 da /funcionalidades). Só a primeira tela conta,
 * como no CLS: a fonte chega em segundos, antes de a pessoa rolar, e abaixo
 * dela uma linha que já encosta na borda pode quebrar diferente por menos de
 * 1% de largura, o que nenhuma reserva métrica garante.
 */
// sem banco (contraste-e2e): as páginas públicas; no job com banco, o /agendar
// da loja semeada entra por E2E_ROTAS_FONTES (scripts/e2e/agendamento-banco-local.sh)
const ROTAS_PEDIDAS = process.env["E2E_ROTAS_FONTES"];
const ROTAS =
  ROTAS_PEDIDAS === undefined
    ? ["/", "/planos", "/funcionalidades", "/sobre", "/faq"]
    : ROTAS_PEDIDAS.split(",").filter(Boolean);
// a vitrine da loja semeada (E2E_VITRINE_FONTES): a única rota em que a primeira
// tela pode ser só a capa, abaixo de 1024 px (veja o caso)
const VITRINE = process.env["E2E_VITRINE_FONTES"];

/** Abaixo disso a vitrine tem uma coluna só e a capa vai na largura toda. */
const VITRINE_UMA_COLUNA_ATE = 1023;
// definida e vazia (slug que não veio, vars sem valor) não pode virar verde sem medir nada
if (ROTAS.length === 0) throw new Error("E2E_ROTAS_FONTES veio sem rota nenhuma para medir");
// a vitrine nomeada tem de ser medida: senão o desvio dela nunca roda e o spec
// passaria sem cobrir a loja
if (VITRINE !== undefined && !ROTAS.includes(VITRINE))
  throw new Error(`E2E_VITRINE_FONTES (${VITRINE || "vazia"}) fora de E2E_ROTAS_FONTES`);
// 768: o degrau do meio da escala de títulos (o h1 do hero vai a 48 px entre 640 e
// 1023 px; 36 no celular e 60 em tela larga) só existe nessa faixa
const LARGURAS = [390, 768, 1280];
// tamanho do h1 com a classe titulo-hero em cada largura (text-4xl, sm:text-5xl,
// lg:text-6xl): confere que cada largura cai mesmo no seu degrau da escala
const TITULO_HERO_PX: Record<number, number> = { 390: 36, 768: 48, 1280: 60 };
// páginas cujo h1 tem de usar a escala: se a classe sumir de uma delas, o caso
// falha em vez de pular a conferência do tamanho
const ROTAS_COM_TITULO_HERO = new Set(["/", "/planos", "/funcionalidades"]);
/** Diferença de altura (px) até onde um bloco conta como "mesma linha". */
const TOLERANCIA_PX = 3;
const ALTURA_DA_TELA = 900;

// cada caso abre a página duas vezes e espera a tela parar: 30 s é pouco num runner ocupado
test.describe.configure({ timeout: 90_000 });

async function abrir(browser: Browser, rota: string, largura: number, semFontes: boolean) {
  const contexto = await browser.newContext({
    viewport: { width: largura, height: ALTURA_DA_TELA },
    // sem animação (carrossel da home): as duas aberturas mostram a mesma tela
    reducedMotion: "reduce",
  });
  // aviso de consentimento já respondido: ele não faz parte do texto medido
  await contexto.addInitScript(() =>
    localStorage.setItem("brizu-consentimento-v1", JSON.stringify({ analise: false, versao: 1 })),
  );
  if (semFontes) await contexto.route("**/fonts/*.woff2", (r) => r.abort());
  try {
    const page = await contexto.newPage();
    const resposta = await page.goto(rota);
    // rota renomeada não pode virar verde medindo a página de erro
    expect(resposta?.status(), `${rota} respondeu`).toBe(200);
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => document.fonts.ready);
    return page;
  } catch (erro) {
    await contexto.close();
    throw erro;
  }
}

async function medir(page: Page) {
  const ler = () =>
    page.evaluate(() => {
      const main = document.querySelector("main")!.getBoundingClientRect();
      const blocos = [...document.querySelectorAll("main :is(h1,h2,h3,h4,p,li,a,button,label)")]
        .filter((e) => (e as HTMLElement).offsetParent && e.textContent!.trim().length > 2)
        .map((e) => ({
          // identidade do bloco: tag e texto inteiro (o recorte é só para a mensagem)
          chave: `${e.tagName}:${e.textContent!.replace(/\s+/g, " ").trim()}`,
          texto: e.textContent!.trim().slice(0, 40),
          y: Math.round(e.getBoundingClientRect().top + window.scrollY),
          altura: Math.round(e.getBoundingClientRect().height),
        }));
      // a foto que abre o main (a capa da vitrine), com o que prova que ela está lá:
      // carregada, visível e com a caixa que ocupa
      // só imagem com caixa (uma oculta antes da capa tem retângulo zerado)
      const img = [...document.querySelectorAll<HTMLImageElement>("main img")].find((e) => {
        const caixa = e.getBoundingClientRect();
        return caixa.width > 0 && Math.abs(caixa.top - main.top) <= 64;
      });
      const r = img?.getBoundingClientRect();
      const capa =
        img && r
          ? {
              topo: r.top + window.scrollY,
              fundo: r.bottom + window.scrollY,
              largura: r.width,
              altura: r.height,
              carregada: img.complete && img.naturalWidth > 0,
              // ancestrais incluídos (opacidade e visibility não herdadas no próprio img)
              visivel: img.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
            }
          : null;
      // o h1 visível de verdade (ancestrais incluídos), para o desvio da capa
      const h1Visivel =
        document
          .querySelector("main h1")
          ?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ?? false;
      // o topo do main pega o cabeçalho
      return { blocos, topo: Math.round(main.top + window.scrollY), capa, h1Visivel };
    });
  // a home completa blocos depois de hidratar: mede quando a tela ficar igual
  // em 3 leituras seguidas; se não parar em ~10 s, falha dizendo isso
  let medida = await ler();
  let iguais = 1;
  // 42 leituras: as 40 do prazo mais as 2 que confirmam uma tela parada no fim dele
  for (let i = 0; i < 42 && iguais < 3; i++) {
    await page.waitForTimeout(250);
    const deNovo = await ler();
    iguais = JSON.stringify(deNovo) === JSON.stringify(medida) ? iguais + 1 : 1;
    medida = deNovo;
  }
  expect(iguais, "a tela não parou de mudar em 10 s").toBe(3);
  return medida;
}

/** Estado de cada face carregada para a página, por família e peso. */
function faces(page: Page) {
  return page.evaluate(() =>
    [...document.fonts]
      .filter((f) => f.status !== "unloaded")
      .map((f) => ({ familia: f.family.replaceAll('"', ""), peso: f.weight, estado: f.status })),
  );
}

for (const largura of LARGURAS) {
  for (const rota of ROTAS) {
    test(`${rota} em ${largura}px: a troca da reserva pela fonte da marca não muda as linhas`, async ({
      browser,
    }) => {
      const comMarca = await abrir(browser, rota, largura, false);
      let marca: Awaited<ReturnType<typeof medir>>;
      let h1Marca: FolgaDoH1 | null = null;
      let h1Reserva: FolgaDoH1 | null = null;
      try {
        // mede só com a Inter e a Sora já carregadas (senão compararia reserva
        // com reserva), e confere de novo depois: uma face pedida durante a
        // medida também tem de ter chegado
        await comMarca.waitForFunction(() =>
          ["Inter", "Sora"].every((familia) =>
            [...document.fonts].some(
              (f) => f.family.replaceAll('"', "") === familia && f.status === "loaded",
            ),
          ),
        );
        marca = await medir(comMarca);
        // nas páginas cujo h1 usa a escala de títulos, a largura cai no degrau
        // esperado (sem isso, um breakpoint quebrado passaria com o h1 noutro tamanho)
        const h1 = await comMarca.evaluate(() => {
          const e = document.querySelector("main h1");
          return e
            ? {
                hero: e.classList.contains("titulo-hero"),
                px: parseFloat(getComputedStyle(e).fontSize),
              }
            : null;
        });
        expect(h1, `${rota} em ${largura}px: a página não tem h1 no main`).not.toBeNull();
        if (ROTAS_COM_TITULO_HERO.has(rota))
          expect(h1!.hero, `${rota} em ${largura}px: o h1 deixou a classe titulo-hero`).toBe(true);
        if (h1!.hero)
          expect(h1!.px, `${rota} em ${largura}px: tamanho do h1`).toBe(TITULO_HERO_PX[largura]);
        h1Marca = await comMarca.evaluate(medirFolgaDoH1);
        await comMarca.waitForFunction(
          () => ![...document.fonts].some((f) => f.status === "loading"),
        );
        // a Inter e a Sora chegaram (a reserva da outra plataforma pode aparecer
        // com erro: um caractere fora da fonte desce a pilha até ela)
        for (const f of (await faces(comMarca)).filter(
          (f) => f.familia === "Inter" || f.familia === "Sora",
        ))
          expect(f, JSON.stringify(f)).toMatchObject({ estado: "loaded" });
      } finally {
        await comMarca.context().close();
      }

      const semMarca = await abrir(browser, rota, largura, true);
      let reserva: Awaited<ReturnType<typeof medir>>;
      try {
        reserva = await medir(semMarca);
        h1Reserva = await semMarca.evaluate(medirFolgaDoH1);
        const estados = await faces(semMarca);
        // a Inter e a Sora não chegaram; as reservas vieram do aparelho: a da
        // Arial (Windows, macOS) ou, sem ela, a da Liberation Sans (Linux, CI).
        // A família da outra plataforma pode dar erro; a usada, nunca.
        for (const f of estados.filter((f) => f.familia === "Inter" || f.familia === "Sora"))
          expect(f, JSON.stringify(f)).toMatchObject({ estado: "error" });
        for (const fonte of ["Inter", "Sora"]) {
          const daReserva = estados.filter((f) => f.familia.startsWith(`${fonte} Fallback`));
          const usadas = ["Arial", "Liberation"]
            .map((local) =>
              daReserva.filter(
                (f) => (f.familia.endsWith("Liberation") ? "Liberation" : "Arial") === local,
              ),
            )
            .filter((familia) => familia.length > 0 && familia.every((f) => f.estado === "loaded"));
          expect(usadas.length, `${fonte}: ${JSON.stringify(daReserva)}`).toBeGreaterThan(0);
        }
      } finally {
        await semMarca.context().close();
      }

      // o h1 nas duas fontes: a quebra tem de ser a mesma em toda página e
      // largura; a folga (até quanto a coluna varia sem a quebra mudar) vai no
      // log, e é exigida só onde o título tem as quebras fixas (TITULOS_FIXOS)
      expect(h1Marca, `${rota} em ${largura}px: h1 sem medida`).not.toBeNull();
      expect(h1Reserva, `${rota} em ${largura}px: h1 sem medida`).not.toBeNull();
      console.log(
        `[folga do h1] ${rota} em ${largura}px — ${registroDaFolga("marca", h1Marca!)}; ${registroDaFolga("reserva", h1Reserva!)}; mesmas quebras: ${h1Marca!.quebras === h1Reserva!.quebras ? "sim" : "NÃO"}`,
      );
      expect
        .soft(h1Reserva!.textos, `${rota} em ${largura}px: linhas do h1 na reserva`)
        .toEqual(h1Marca!.textos);
      const fixo = TITULOS_FIXOS[rota];
      if (fixo && largura >= fixo.desde)
        for (const [fonte, h1] of [
          ["marca", h1Marca!],
          ["reserva", h1Reserva!],
        ] as const)
          expect
            .soft(h1.folga, `${rota} em ${largura}px: folga do h1 na ${fonte}`)
            .toBeGreaterThanOrEqual(FOLGA_MINIMA);
      // as duas aberturas têm de mostrar os mesmos blocos, na mesma ordem, para o
      // pareamento abaixo comparar o mesmo elemento
      expect(reserva.blocos.map((b) => b.chave)).toEqual(marca.blocos.map((b) => b.chave));
      // na primeira tela com a marca OU com a reserva (tests/support/fontes-reserva.ts)
      // a primeira tela de texto. Na vitrine da loja abaixo de 1024 px, a capa vai
      // numa coluna só, na largura toda, em 4:5 (capa padrão) ou 1:1 (foto própria),
      // src/routes/$slug.tsx: a 768 px são 736 x 920 px (768 menos 2 x 16 de margem),
      // e o nome começa abaixo da tela de 900 px. Lá a tela medida é a que começa no
      // fim da capa (quem rola para ler o nome); em toda outra rota, a do topo.
      let inicio = 0;
      // TEMPORÁRIO (só a vitrine, até 1023 px, e só com a primeira tela sem texto): apagar este ramo à mão quando a vitrine puser o nome e a ação na primeira tela em tablet; aí todas as rotas voltam ao caminho estrito
      if (blocosDaPrimeiraTela(marca.blocos, reserva.blocos, ALTURA_DA_TELA).length === 0) {
        expect(
          rota,
          `${rota} em ${largura}px: primeira tela sem texto fora da vitrine da loja`,
        ).toBe(VITRINE);
        expect(
          largura,
          `${rota} em ${largura}px: primeira tela sem texto com a vitrine em colunas`,
        ).toBeLessThanOrEqual(VITRINE_UMA_COLUNA_ATE);
        for (const [fonte, medida] of [
          ["marca", marca],
          ["reserva", reserva],
        ] as const) {
          const c = medida.capa;
          const onde = `${rota} em ${largura}px (${fonte})`;
          expect(medida.blocos.length, `${onde}: nenhum bloco de texto`).toBeGreaterThan(0);
          expect(c, `${onde}: sem a capa no topo do main`).not.toBeNull();
          expect(c!.topo, `${onde}: a capa não começa na primeira tela`).toBeLessThan(
            ALTURA_DA_TELA / 2,
          );
          expect(c!.carregada, `${onde}: capa não carregou`).toBe(true);
          expect(c!.visivel, `${onde}: capa escondida`).toBe(true);
          expect(c!.largura, `${onde}: capa mais larga que a tela`).toBeLessThanOrEqual(largura);
          expect(medida.h1Visivel, `${onde}: h1 escondido`).toBe(true);
          const proporcao = c!.altura / c!.largura;
          expect(
            [5 / 4, 1].some((p) => Math.abs(proporcao - p) <= 0.02),
            `${onde}: capa em ${proporcao.toFixed(3)}, nem 4:5 nem 1:1`,
          ).toBe(true);
          expect(
            Math.floor(c!.fundo),
            `${onde}: a capa não chega à borda da tela`,
          ).toBeGreaterThanOrEqual(ALTURA_DA_TELA);
          // nada de texto acima ou ao lado dela: o texto começa onde a capa acaba
          expect(
            Math.min(...medida.blocos.map((b) => b.y)),
            `${onde}: texto antes do fim da capa`,
          ).toBeGreaterThanOrEqual(Math.floor(c!.fundo) - TOLERANCIA_PX);
        }
        expect(Math.abs(reserva.capa!.fundo - marca.capa!.fundo)).toBeLessThanOrEqual(
          TOLERANCIA_PX,
        );
        inicio = Math.floor(marca.capa!.fundo);
        console.log(
          `[fontes-reserva] ${rota} em ${largura}px: a capa ocupa a primeira tela (até y=${inicio}); medida a tela que começa nela`,
        );
      }
      const naTela = blocosDaPrimeiraTela(marca.blocos, reserva.blocos, inicio + ALTURA_DA_TELA);
      expect(naTela.length).toBeGreaterThan(0);
      // o título da página está entre os medidos, em toda largura: é ele que muda
      // de degrau na escala (36, 48 e 60 px), e sem ele a largura não provaria nada
      expect(
        naTela.some((b) => b.chave.startsWith("H1:")),
        `${rota} em ${largura}px: o h1 não está na primeira tela medida`,
      ).toBe(true);
      const mudaram = naTela
        .filter(
          (b) =>
            Math.abs(b.altura - b.reserva.altura) > TOLERANCIA_PX ||
            Math.abs(b.y - b.reserva.y) > TOLERANCIA_PX,
        )
        .map(
          (b) =>
            `${b.texto}: y ${b.y} -> ${b.reserva.y}, altura ${b.altura} -> ${b.reserva.altura}`,
        );
      expect(mudaram).toEqual([]);
      expect(Math.abs(reserva.topo - marca.topo)).toBeLessThanOrEqual(TOLERANCIA_PX);
    });
  }
}

// os títulos com as quebras fixas (<br> em cada linha a partir de uma largura;
// src/routes/planos.tsx e src/routes/sobre.tsx): de "desde" em diante, as
// linhas prometidas, as mesmas nas duas fontes e com folga
const TITULOS_FIXOS: Record<string, { desde: number; linhas: (largura: number) => string[] }> = {
  "/planos": {
    desde: 640,
    linhas: (largura) =>
      largura < 768
        ? ["O preço de um", "atendimento.", "O retorno de uma", "agenda cheia."]
        : ["O preço de um atendimento.", "O retorno de uma", "agenda cheia."],
  },
  "/sobre": {
    desde: 768,
    linhas: () => [
      "Sinal via Pix e lembretes no",
      "WhatsApp para negócios",
      "de beleza e bem-estar.",
    ],
  },
};
// os degraus dos títulos: 48 px de 640 (hero) ou 768 (página) a 1023 px, e 60 px
// (hero) de 1024 em diante; nas bordas e no meio de cada faixa
const LARGURAS_DO_DEGRAU = [640, 700, 767, 768, 900, 1023, 1024, 1280];
for (const [rota, fixo] of Object.entries(TITULOS_FIXOS))
  if (ROTAS.includes(rota))
    test(`${rota}: as linhas do h1 são as prometidas e as mesmas nas duas fontes, com folga, em todo o degrau`, async ({
      browser,
    }) => {
      const larguras = LARGURAS_DO_DEGRAU.filter((l) => l >= fixo.desde);
      const medirNasLarguras = async (semFontes: boolean) => {
        const page = await abrir(browser, rota, larguras[0]!, semFontes);
        try {
          // com a marca, a face do h1 (Sora 700) carregada; sem ela, nenhuma Sora
          const soraDoH1 = () =>
            [...document.fonts].some(
              (f) => f.family.replaceAll('"', "") === "Sora" && f.status === "loaded",
            ) && document.fonts.check('700 48px "Sora"');
          if (!semFontes) await page.waitForFunction(soraDoH1);
          const medidas: Record<number, FolgaDoH1 | null> = {};
          for (const largura of larguras) {
            await page.setViewportSize({ width: largura, height: ALTURA_DA_TELA });
            // dois quadros: o layout da largura nova assentado antes de medir
            await page.evaluate(
              () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))),
            );
            // nenhuma face chegando no meio da medida (a largura nova pode pedir outra)
            await page.waitForFunction(
              () => ![...document.fonts].some((f) => f.status === "loading"),
            );
            expect(await page.evaluate(soraDoH1), `${largura}px: Sora do h1`).toBe(!semFontes);
            medidas[largura] = await page.evaluate(medirFolgaDoH1);
          }
          return medidas;
        } finally {
          await page.context().close();
        }
      };
      const marca = await medirNasLarguras(false);
      const reserva = await medirNasLarguras(true);
      // todas as larguras antes de reprovar: uma rodada diz tudo
      for (const largura of larguras) {
        const [m, r] = [marca[largura], reserva[largura]];
        expect.soft(m, `${largura}px: h1 sem medida`).not.toBeNull();
        expect.soft(r, `${largura}px: h1 sem medida`).not.toBeNull();
        if (!m || !r) continue;
        console.log(
          `[folga do h1] ${rota} em ${largura}px (degrau) — ${registroDaFolga("marca", m)}; ${registroDaFolga("reserva", r)}`,
        );
        const prometidas = fixo.linhas(largura);
        expect.soft(m.textos, `${largura}px: linhas do h1 na marca`).toEqual(prometidas);
        expect.soft(r.textos, `${largura}px: linhas do h1 na reserva`).toEqual(prometidas);
        expect.soft(m.folga, `${largura}px: folga na marca`).toBeGreaterThanOrEqual(FOLGA_MINIMA);
        expect.soft(r.folga, `${largura}px: folga na reserva`).toBeGreaterThanOrEqual(FOLGA_MINIMA);
      }
    });
