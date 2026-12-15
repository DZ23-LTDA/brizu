import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";

// CLS da /funcionalidades: a Inter e a Sora só ficam prontas depois do primeiro
// JavaScript pesado, e até lá o texto pinta numa fonte do sistema. As faces
// "Inter Fallback" e "Sora Fallback" (Arial) e "… Fallback Liberation"
// (Liberation Sans, a do Linux e do CI), ajustadas às medidas de cada fonte,
// fazem a troca não mexer no layout. Duas famílias porque o espaço da regular
// pede valores diferentes nas duas plataformas.

const css = readFileSync(new URL("../../src/styles.css", import.meta.url), "utf8");

function faces(familia: string): string[] {
  return [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)]
    .map(([, corpo]) => corpo)
    .filter((corpo) => new RegExp(`font-family:\\s*"${familia}"`).test(corpo));
}

/**
 * unitsPerEm (head), métricas typo e fsSelection (OS/2) lidos do próprio woff2.
 * O woff2 só transforma glyf, loca e hmtx; head e OS/2 saem do bloco brotli
 * como estão, na ordem do diretório de tabelas.
 */
function medidasDoWoff2(arquivo: string) {
  const b = readFileSync(new URL(`../../public/fonts/${arquivo}`, import.meta.url));
  expect(b.toString("latin1", 0, 4)).toBe("wOF2");
  const numTabelas = b.readUInt16BE(12);
  const tamanhoComprimido = b.readUInt32BE(20);
  const lerBase128 = (p: number): [number, number] => {
    let v = 0;
    for (let i = 0; i < 5; i++) {
      const byte = b[p + i];
      v = v * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return [v, p + i + 1];
    }
    throw new Error("UIntBase128 inválido");
  };
  const TAGS: Record<number, string> = { 1: "head", 6: "OS/2" };
  let p = 48;
  let deslocamento = 0;
  const tabelas: Record<string, number> = {};
  for (let i = 0; i < numTabelas; i++) {
    const flags = b[p++];
    const indice = flags & 0x3f;
    let tag = TAGS[indice] ?? String(indice);
    if (indice === 0x3f) {
      tag = b.toString("latin1", p, p + 4);
      p += 4;
    }
    let tamanho;
    [tamanho, p] = lerBase128(p);
    // glyf e loca (índices 10 e 11, ou com a tag escrita) com versão 0 são as transformadas
    const glyfOuLoca = ["10", "11", "glyf", "loca"].includes(tag);
    const transformada = glyfOuLoca === (flags >> 6 === 0);
    if (transformada) [tamanho, p] = lerBase128(p);
    tabelas[tag] = deslocamento;
    deslocamento += tamanho;
  }
  const dados = brotliDecompressSync(b.subarray(p, p + tamanhoComprimido));
  const os2 = tabelas["OS/2"];
  return {
    upm: dados.readUInt16BE(tabelas.head + 18),
    usaTypo: (dados.readUInt16BE(os2 + 62) & (1 << 7)) !== 0,
    ascent: dados.readInt16BE(os2 + 68),
    descent: dados.readInt16BE(os2 + 70),
    lineGap: dados.readInt16BE(os2 + 72),
  };
}

const pct = (face: string, prop: string) =>
  Number(new RegExp(`${prop}:\\s*([\\d.]+)%`).exec(face)?.[1]);

describe.each([
  ["Inter Fallback", "inter-latin.woff2", "Arial", "Liberation"],
  ["Sora Fallback", "sora-latin.woff2", "Arial", "Liberation"],
  ["Inter Fallback Liberation", "inter-latin.woff2", "Liberation Sans", "Arial"],
  ["Sora Fallback Liberation", "sora-latin.woff2", "Liberation Sans", "Arial"],
])("reserva métrica %s", (familia, arquivo, fonteLocal, outraFonte) => {
  const lista = faces(familia);
  // faces das letras e, declaradas depois (valem por cima), as do espaço
  const letras = lista.filter((f) => !/unicode-range/.test(f));
  const espacos = lista.filter((f) => /unicode-range/.test(f));

  const faixa = (face: string) =>
    /font-weight:\s*(\d+)\s+(\d+)/.exec(face)!.slice(1).map(Number) as [number, number];

  it("cobre todos os pesos, de 100 a 900, sem buraco nem sobreposição", () => {
    expect(letras.length).toBeGreaterThanOrEqual(2);
    const faixas = letras.map(faixa).sort((a, b) => a[0] - b[0]);
    expect(faixas[0][0]).toBe(100);
    for (let i = 1; i < faixas.length; i++) expect(faixas[i][0]).toBe(faixas[i - 1][1] + 1);
    expect(faixas.at(-1)![1]).toBe(900);
  });

  it("o espaço tem face própria em cada faixa, declarada depois das letras", () => {
    // o espaço da fonte local não bate com o da Inter nem com o da Sora: sem
    // esta face, linhas com muitas palavras quebram diferente
    expect(espacos.map(faixa)).toEqual(letras.map(faixa));
    espacos.forEach((face, i) => {
      expect(face).toMatch(/unicode-range:\s*U\+0020,\s*U\+00A0;/);
      // ajuste próprio, não o das letras
      expect(pct(face, "size-adjust")).not.toBe(pct(letras[i]!, "size-adjust"));
    });
    const ultimaLetra = css.lastIndexOf(letras.at(-1)!);
    for (const face of espacos) expect(css.indexOf(face)).toBeGreaterThan(ultimaLetra);
  });

  it("usa só a fonte do aparelho da família (nenhum pedido de rede), no peso certo", () => {
    for (const face of lista) {
      expect(face).not.toMatch(/url\(/);
      // de 550 para cima a reserva é o negrito; abaixo, o regular
      const sufixo = faixa(face)[0] >= 550 ? " Bold" : "";
      expect(face).toContain(`local("${fonteLocal}${sufixo}")`);
      // a outra plataforma tem família própria (valores diferentes)
      expect(face).not.toContain(outraFonte);
      if (!sufixo) expect(face).not.toMatch(/Bold/);
    }
  });

  it("as alturas são as métricas typo da fonte divididas pelo size-adjust", () => {
    const m = medidasDoWoff2(arquivo);
    // com USE_TYPO_METRICS o navegador usa as métricas typo da web font
    expect(m.usaTypo).toBe(true);
    for (const face of lista) {
      const ajuste = pct(face, "size-adjust") / 100;
      expect(ajuste).toBeGreaterThan(0.7);
      expect(ajuste).toBeLessThan(1.2);
      expect(pct(face, "ascent-override")).toBeCloseTo(((m.ascent / m.upm) * 100) / ajuste, 1);
      expect(pct(face, "descent-override")).toBeCloseTo(((-m.descent / m.upm) * 100) / ajuste, 1);
      expect(pct(face, "line-gap-override")).toBeCloseTo(((m.lineGap / m.upm) * 100) / ajuste, 1);
    }
  });
});

describe("pilhas de fonte", () => {
  const pilha = (variavel: string) =>
    (new RegExp(`--${variavel}:\\s*([^;]+);`).exec(css)?.[1] ?? "")
      .split(",")
      .map((s) => s.trim().replaceAll('"', ""));

  it("os títulos caem na reserva da Sora (Arial, depois Liberation) logo depois dela", () => {
    expect(pilha("font-display").slice(0, 3)).toEqual([
      "Sora",
      "Sora Fallback",
      "Sora Fallback Liberation",
    ]);
  });

  it("o texto cai na reserva da Inter (Arial, depois Liberation) logo depois dela", () => {
    expect(pilha("font-sans").slice(0, 3)).toEqual([
      "Inter",
      "Inter Fallback",
      "Inter Fallback Liberation",
    ]);
  });

  it("a Inter e a Sora continuam carregadas pelo CSS, com swap", () => {
    for (const [familia, arquivo] of [
      ["Inter", "inter-latin.woff2"],
      ["Sora", "sora-latin.woff2"],
    ]) {
      const [face] = faces(familia);
      expect(face).toContain(`url("/fonts/${arquivo}")`);
      expect(face).toMatch(/font-display:\s*swap/);
    }
  });
});

describe("quebra do texto nas páginas públicas", () => {
  const cabecalho = readFileSync(
    new URL("../../src/components/public/public-header.tsx", import.meta.url),
    "utf8",
  );

  // linha encostada na borda quebra diferente por 1 px no Linux (o Chromium
  // arredonda a largura de cada letra): pretty no texto corrido evita isso
  it("texto corrido com pretty e títulos com balance, só nas páginas públicas", () => {
    expect(cabecalho).toMatch(/data-cabecalho-publico=""/);
    expect(css).toMatch(
      /body:has\(header\[data-cabecalho-publico\]\) main p \{\s*text-wrap: pretty;/,
    );
    expect(css).toMatch(
      /body:has\(header\[data-cabecalho-publico\]\) main :is\(h1, h2, h3, h4\) \{\s*text-wrap: balance;/,
    );
  });
});
