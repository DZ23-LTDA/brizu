import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/*
 * CONTRASTE AA DOS TOKENS DE COR (fase 3.2 do plano).
 *
 * Cada par texto/fundo do tema tem de passar no WCAG nos DOIS temas (:root e
 * :root[data-theme="dark"]). Medir na tela não é confiável (fundos herdados,
 * camadas, animação); calculado a partir dos tokens, o teste vale para todas
 * as telas que usam o par, inclusive as atrás de login.
 *
 * Cor em oklch() é convertida para sRGB (OKLab -> LMS -> sRGB linear) e a razão
 * é a do WCAG 2.x: (L1 + 0,05) / (L2 + 0,05).
 *
 * Cor sólida fora do gamut sRGB: o Chromium recorta canal por canal, igual ao
 * modelo daqui (medido com pixels reais nas 16 cores fora do gamut do tema em
 * 2026-12-02: diferença 0/255). Com transparência (color-mix in oklab com
 * transparent) o Chromium compõe em sRGB estendido; por isso, nos pares com
 * /NN listados abaixo, o token tem de estar dentro do gamut, e aí o modelo bate
 * (até 2/255 medido).
 *
 * ESCOPO: os pares texto/fundo do tema, o vermelho (destructive) e a barra
 * lateral, incluindo os usos deles com transparência. Os outros usos de token
 * com /NN no src (gold, muted, primary, status-*...) NÃO estão cobertos aqui:
 * são o próximo lote (auditoria das combinações com opacidade).
 */

const css = readFileSync(join(__dirname, "..", "..", "src/styles.css"), "utf8");

function bloco(seletor: string): string {
  const inicio = css.indexOf(`${seletor} {`);
  if (inicio < 0) throw new Error(`bloco não encontrado: ${seletor}`);
  const fim = css.indexOf("\n}", inicio);
  if (fim < 0) throw new Error(`fechamento não encontrado: ${seletor}`);
  return css.slice(inicio, fim);
}

function variaveis(texto: string): Record<string, string> {
  const saida: Record<string, string> = {};
  for (const m of texto.matchAll(/^\s*--([a-z0-9-]+):\s*([^;]+);/gm)) saida[m[1]] = m[2].trim();
  return saida;
}

const CLARO = variaveis(bloco(":root"));
const ESCURO = { ...CLARO, ...variaveis(bloco(':root[data-theme="dark"]')) };

/** sRGB linear (0..1) de um oklch(L C h) ou #rrggbb. */
function linear(valor: string): [number, number, number] {
  const ok = valor.match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/);
  if (ok) {
    const L = Number(ok[1]);
    const C = Number(ok[2]);
    const h = (Number(ok[3]) * Math.PI) / 180;
    const a = C * Math.cos(h);
    const b = C * Math.sin(h);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const prende = (x: number) => Math.min(1, Math.max(0, x));
    return [
      prende(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
      prende(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
      prende(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    ];
  }
  const hex = valor.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const canal = (i: number) => {
      const c = parseInt(hex[1].slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return [canal(0), canal(2), canal(4)];
  }
  throw new Error(`cor em formato não suportado pelo teste: ${valor}`);
}

/** Valor final do token, seguindo var(--outro) até uma cor. */
function resolver(tema: Record<string, string>, nome: string, visitados: string[] = []): string {
  const valor = tema[nome];
  if (!valor) throw new Error(`token não definido no tema: --${nome}`);
  const ref = valor.match(/^var\(--([a-z0-9-]+)\)$/);
  if (!ref) return valor;
  if (visitados.includes(ref[1])) throw new Error(`referência circular: --${nome}`);
  return resolver(tema, ref[1], [...visitados, nome]);
}

const paraSrgb = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const paraLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/**
 * Cor (sRGB linear) de um fundo. "destructive/10 sobre card" = a classe
 * bg-destructive/10 sobre a superfície card: o navegador mistura em sRGB
 * codificado (alfa 0,10), então a mistura é feita nesse espaço.
 */
/** O oklch cabe no sRGB sem recorte? (tolerância de arredondamento: 1e-4) */
function dentroDoSrgb(valor: string): boolean {
  const ok = valor.match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/);
  if (!ok) return true; // hex já está no sRGB
  const L = Number(ok[1]);
  const C = Number(ok[2]);
  const h = (Number(ok[3]) * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].every((x) => x >= -1e-4 && x <= 1 + 1e-4);
}

function fundoLinear(tema: Record<string, string>, fundo: string): [number, number, number] {
  const alfa = fundo.match(/^([a-z0-9-]+)\/(\d+) sobre ([a-z0-9-]+)$/);
  if (!alfa) return linear(resolver(tema, fundo));
  // Com transparência, cor fora do sRGB pinta diferente conforme o navegador
  // (o Chromium compõe em sRGB estendido e só recorta no fim): o modelo daqui
  // só é exato dentro do gamut, então o token tem de estar nele.
  if (!dentroDoSrgb(resolver(tema, alfa[1]))) {
    throw new Error(`--${alfa[1]} fora do gamut sRGB: não use com transparência`);
  }
  const frente = linear(resolver(tema, alfa[1]));
  const atras = linear(resolver(tema, alfa[3]));
  const a = Number(alfa[2]) / 100;
  return frente.map((x, i) => paraLinear(a * paraSrgb(x) + (1 - a) * paraSrgb(atras[i]))) as [
    number,
    number,
    number,
  ];
}

function razao(tema: Record<string, string>, texto: string, fundo: string): number {
  // texto também pode ser composto ("sidebar-foreground/70 sobre sidebar")
  const cores = { texto: fundoLinear(tema, texto), fundo: fundoLinear(tema, fundo) };
  const luz = ([r, g, b]: [number, number, number]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const [maior, menor] = [luz(cores.texto), luz(cores.fundo)].sort((p, q) => q - p);
  return (maior + 0.05) / (menor + 0.05);
}

// [texto, fundo, mínimo]. 4,5 = texto comum; 3 = componente/texto grande.
const PARES: Array<[string, string, number]> = [
  ["foreground", "background", 4.5],
  ["foreground", "surface", 4.5],
  ["card-foreground", "card", 4.5],
  ["popover-foreground", "popover", 4.5],
  ["primary-foreground", "primary", 4.5],
  ["secondary-foreground", "secondary", 4.5],
  ["muted-foreground", "muted", 4.5],
  ["muted-foreground", "background", 4.5],
  ["muted-foreground", "card", 4.5],
  ["accent-foreground", "accent", 4.5],
  ["gold-foreground", "gold", 4.5],
  ["gold-ink", "background", 4.5],
  ["gold-ink", "card", 4.5],
  // vermelho como texto (text-destructive: erros, valores negativos, "Cancelar")
  ["destructive", "background", 4.5],
  ["destructive", "card", 4.5],
  ["destructive", "popover", 4.5],
  ["destructive", "muted", 4.5],
  ["destructive", "secondary", 4.5],
  // alertas: bg-destructive/5 e /10 com text-destructive, no fundo e no card
  ["destructive", "destructive/5 sobre background", 4.5],
  ["destructive", "destructive/5 sobre card", 4.5],
  ["destructive", "destructive/10 sobre background", 4.5],
  ["destructive", "destructive/10 sobre card", 4.5],
  // e como fundo de botão (bg-destructive + text-destructive-foreground),
  // com o hover /90 do botão e o /80 do badge e do "cancelado" da agenda
  ["destructive-foreground", "destructive", 4.5],
  ["destructive-foreground", "destructive/90 sobre background", 4.5],
  ["destructive-foreground", "destructive/80 sobre background", 4.5],
  ["destructive-foreground", "destructive/80 sobre card", 4.5],
  ["status-sucesso-fg", "status-sucesso-bg", 4.5],
  ["status-aviso-fg", "status-aviso-bg", 4.5],
  ["status-erro-fg", "status-erro-bg", 4.5],
  ["status-faltou-fg", "status-faltou-bg", 4.5],
  ["status-info-fg", "status-info-bg", 4.5],
  ["status-chegou-fg", "status-chegou-bg", 4.5],
  ["status-neutro-fg", "status-neutro-bg", 4.5],
  ["status-sucesso-fg", "card", 4.5],
  ["status-sucesso-fg", "background", 4.5],
  ["success-foreground", "success", 4.5],
  // barra lateral do painel (eram só mapeados no @theme, sem valor)
  ["sidebar-foreground", "sidebar", 4.5],
  ["sidebar-primary-foreground", "sidebar-primary", 4.5],
  ["sidebar-accent-foreground", "sidebar-accent", 4.5],
  ["muted-foreground", "sidebar", 4.5],
  // texto secundário da barra lateral (text-sidebar-foreground/70 no admin):
  // a cor do texto composta a 70% sobre a barra
  ["sidebar-foreground/70 sobre sidebar", "sidebar", 4.5],
];

describe("contraste AA dos tokens de cor", () => {
  for (const [nomeTema, tema] of [
    ["claro", CLARO],
    ["escuro", ESCURO],
  ] as const) {
    it.each(PARES)(`${nomeTema}: --%s sobre --%s ≥ %s:1`, (texto, fundo, minimo) => {
      const r = razao(tema, texto, fundo);
      expect(r, `${texto}/${fundo} = ${r.toFixed(3)}:1`).toBeGreaterThanOrEqual(minimo);
    });
  }

  it("todo token de cor mapeado no @theme tem valor nos dois temas", () => {
    const mapeados = [...css.matchAll(/--color-([a-z0-9-]+):\s*var\(--([a-z0-9-]+)\)/g)].map(
      (m) => m[2],
    );
    expect(mapeados.length).toBeGreaterThan(20);
    for (const nome of mapeados) {
      expect(() => resolver(CLARO, nome), `claro: --${nome}`).not.toThrow();
      expect(() => resolver(ESCURO, nome), `escuro: --${nome}`).not.toThrow();
    }
  });

  it("só existem os dois blocos de tema cobertos aqui (um tema novo precisa entrar no teste)", () => {
    // blocos que (re)definem a cor de fundo do tema
    const blocos = [...css.matchAll(/^([^{}\n]+)\{[^{}]*--background:/gm)].map((m) => m[1].trim());
    expect(blocos).toEqual([":root", ':root[data-theme="dark"]']);
    // nenhuma regra por preferência do sistema (o tema escuro vem só do data-theme)
    expect(css).not.toMatch(/@media[^{]*prefers-color-scheme/);
  });

  it("cor fora do gamut sRGB com transparência reprova (o modelo só é exato dentro dele)", () => {
    const tema = {
      fora: "oklch(0.74 0.2 27)",
      dentro: "oklch(0.74 0.158 27)",
      fundo: "oklch(0.2 0 0)",
    };
    expect(() => razao(tema, "fundo", "fora/80 sobre fundo")).toThrow(/fora do gamut/);
    expect(() => razao(tema, "fundo", "dentro/80 sobre fundo")).not.toThrow();
  });

  it("texto da barra lateral do admin com opacidade nunca abaixo de 70% (o par medido acima)", () => {
    const admin = readFileSync(
      join(__dirname, "..", "..", "src/routes/_authenticated/admin/route.tsx"),
      "utf8",
    );
    // nenhum uso com opacidade abaixo de 70%, em qualquer lugar do arquivo
    const usos = [...admin.matchAll(/text-sidebar-[a-z-]+\/(\d+)/g)].map((m) => Number(m[1]));
    for (const opacidade of usos) expect(opacidade).toBeGreaterThanOrEqual(70);
    // e cada um dos 3 contextos de hoje continua com a classe /70 no próprio elemento
    const linhaCom = (marcador: string) => {
      const linha = admin.split("\n").find((l) => l.includes(marcador));
      expect(linha, marcador).toBeDefined();
      return linha!;
    };
    expect(linhaCom(">Painel administrativo<")).toContain("text-sidebar-foreground/70");
    expect(linhaCom(">Favoritos<")).toContain("text-sidebar-foreground/70");
    expect(linhaCom("group-hover:opacity-100 px-1.5")).toContain("text-sidebar-foreground/70");
  });

  it("a conversão bate com valores conhecidos (preto/branco = 21:1)", () => {
    const tema = { a: "oklch(1 0 0)", b: "oklch(0 0 0)", c: "#ffffff", d: "#000000" };
    expect(razao(tema, "a", "b")).toBeCloseTo(21, 1);
    expect(razao(tema, "c", "d")).toBeCloseTo(21, 1);
  });
});
