import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join, relative } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { getPictureSources } from "@/lib/conteudo/picture-sources";
import { CONFERIDOS_NA_TELA, ehDoRodape } from "../support/contraste-na-tela";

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
 * ESCOPO: os pares texto/fundo sólidos do tema (PARES) e, pela varredura do
 * src (3.2b), todo texto sobre fundo com opacidade (bg-token/NN), medido no
 * contexto em que aparece. Os limites estão no comentário da varredura.
 */

const RAIZ = join(__dirname, "..", "..");
const css = readFileSync(join(RAIZ, "src/styles.css"), "utf8");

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

// text-white / text-black aparecem como cor de texto sobre fundos do tema
const LITERAIS = { white: "#ffffff", black: "#000000" };
const CLARO = { ...LITERAIS, ...variaveis(bloco(":root")) };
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
  // a camada de trás também pode ser composta: "white/90 sobre white/10 sobre marinho"
  const alfa = fundo.match(/^([a-z0-9-]+)\/(\d+) sobre (.+)$/);
  if (!alfa) return linear(resolver(tema, fundo));
  // Com transparência, cor fora do sRGB pinta diferente conforme o navegador
  // (o Chromium compõe em sRGB estendido e só recorta no fim): o modelo daqui
  // só é exato dentro do gamut, então o token tem de estar nele.
  if (!dentroDoSrgb(resolver(tema, alfa[1]))) {
    throw new Error(`--${alfa[1]} fora do gamut sRGB: não use com transparência`);
  }
  const frente = linear(resolver(tema, alfa[1]));
  const atras = fundoLinear(tema, alfa[3]);
  const a = Number(alfa[2]) / 100;
  return frente.map((x, i) => paraLinear(a * paraSrgb(x) + (1 - a) * paraSrgb(atras[i]))) as [
    number,
    number,
    number,
  ];
}

/** Texto com transparência (white/90) se compõe sobre o fundo já composto. */
const textoSobre = (texto: string, fundo: string): [string, string] => [
  texto.includes("/") ? `${texto} sobre ${fundo}` : texto,
  fundo,
];

function razao(tema: Record<string, string>, texto: string, fundo: string): number {
  // texto também pode ser composto ("sidebar-foreground/70 sobre sidebar")
  const cores = { texto: fundoLinear(tema, texto), fundo: fundoLinear(tema, fundo) };
  const luz = ([r, g, b]: [number, number, number]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const [maior, menor] = [luz(cores.texto), luz(cores.fundo)].sort((p, q) => q - p);
  return (maior + 0.05) / (menor + 0.05);
}

// [texto, fundo, mínimo]. 4,5 = texto comum; 3 = componente/texto grande.
const PARES: Array<[string, string, number]> = [
  // contorno de campo contra cada superfície em que um campo aparece (1.4.11)
  ["input", "background", 3],
  ["input", "surface", 3],
  ["input", "card", 3],
  ["input", "popover", 3],
  ["input", "muted", 3],
  ["input", "secondary", 3],
  // anel de foco (WCAG 1.4.11 e 2.4.11) contra cada superfície em que um controle aparece
  ["ring", "background", 3],
  ["ring", "surface", 3],
  ["ring", "card", 3],
  ["ring", "popover", 3],
  ["ring", "muted", 3],
  ["ring", "secondary", 3],
  ["sidebar-ring", "sidebar", 3],
  ["foreground", "background", 4.5],
  ["foreground", "surface", 4.5],
  // hover do botão outline (hover:bg-muted hover:text-foreground)
  ["foreground", "muted", 4.5],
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
  // cartão de nível da fidelidade (COR_DO_NIVEL leva a cor do texto junto do fundo; os
  // tokens nivel-* não mudam com o tema e o fundo é repetido com dark:bg-, travado em
  // "<Card> com fundo sólido que não muda com o tema")
  ["white", "nivel-bronze", 4.5],
  ["marinho", "nivel-prata", 4.5],
  ["marinho", "nivel-ouro", 4.5],
  ["marinho", "nivel-diamante", 4.5],
  // selo do Growth (classify devolve fundo e texto juntos)
  ["white", "status-sucesso", 4.5],
  ["white", "status-info", 4.5],
  ["white", "status-aviso", 4.5],
  ["white", "status-erro", 4.5],
];

// VARREDURA DO SRC (3.2b). Todo fundo com opacidade (bg-token/NN e as paradas
// de degradê from-/via-/to-token/NN, com ou sem estado: hover:, dark:hover:,
// supports-[...]:) é achado no src junto com a cor de texto do mesmo elemento,
// e o contraste é CALCULADO no contexto em que ele aparece, sem lista à mão.
// O src é lido pelo parser do TypeScript (árvore sintática do TSX): comentário,
// regex e string não confundem a leitura. O contexto sai da árvore JSX:
//  - fora de bloco: sobre background e sobre card, os dois fundos de página;
//  - dentro de um elemento com fundo sólido de token (bg-gold, bg-primary,
//    bg-marinho, bg-muted...): sobre a cor dele;
//  - dentro de um elemento com fundo translúcido (bg-black/80 com filhos):
//    sobre a mistura dele com o contexto de fora;
//  - a cor de texto é a do elemento ou, sem cor própria, a herdada;
//  - fundo ou cor de texto que só existe no escuro (dark:...): só no escuro;
//  - dentro de um elemento com filho direto que é foto, degradê ou textura em
//    absolute inset-0: o fundo real não sai do código, e o par só passa com
//    conferência de pixels em CONFERIDOS_NA_TELA, presa ao arquivo:linha e à
//    assinatura da camada (mudou a foto, a textura ou a opacidade, reprova).
// LIMITES (conferência na tela): o fundo que um componente desenha por dentro
// (<Card>, <Dialog>) conta como página/card; fundo sólido sem /NN fora de
// bloco não é varrido (os pares sólidos ficam em PARES); o fundo que vem de
// variável (${x} com a classe dentro de x) não é visto, por isso a trava de
// template abaixo; o escurecimento por opacity-NN num elemento de texto também
// não (os usos conhecidos ficam em TEXTOS_EM_BLOCO).

// componentes que não desenham texto sobre o próprio fundo
const SEM_TEXTO = new Set(["Progress", "Separator", "Skeleton"]);
// Componentes que desenham o PRÓPRIO fundo translúcido por dentro: quem os usa
// não escreve as classes, então a varredura por arquivo não veria o par sobre a
// foto ou a textura do bloco em que o componente está. Aqui, cada uso conta como
// um elemento com estas classes, no contexto de onde está. O texto tem de ser o
// que o componente escreve (conferido em "os componentes com classe própria...").
const CLASSES_DE_COMPONENTE = new Map<string, { arquivo: string; classes: string }>([
  [
    "BotaoTestarGratis",
    {
      arquivo: "src/components/public/botao-testar-gratis.tsx",
      classes: "bg-gold text-gold-foreground hover:bg-gold/90",
    },
  ],
]);
// todo token do tema (e white/black) conta como fundo
const TOKENS_DE_FUNDO = new Set(Object.keys(CLARO));

// textos com transparência sem fundo próprio dentro de um bloco
// (text-primary-foreground/80 e as opacity-85 / opacity-90 do convite)
const TEXTOS_EM_BLOCO: Array<[string, string]> = [
  ["primary-foreground/80", "primary"],
  ["primary-foreground/85", "primary"],
  ["primary-foreground/90", "primary"],
];

// Pares sobre foto ou textura: a lista e a medida na tela ficam em
// tests/support/contraste-na-tela.ts (o e2e contraste-foto.spec.ts mede de novo).

const textosDe = (classes: string[]) =>
  classes
    .filter((c) => !c.includes(":"))
    .map((c) => c.match(/^text-([a-z0-9-]+?)(?:\/(\d+))?$/))
    .filter((m): m is RegExpMatchArray => !!m && m[1] in CLARO)
    .map((m) => (m[2] ? `${m[1]}/${m[2]}` : m[1]));

/** Um pedaço de texto de classes e os ramos de ternário em que ele está. */
type Pedaco = { texto: string; ramos: Array<[ts.Node, number]> };

/**
 * Pares de UM elemento cujas classes vêm de um ou mais pedaços (cn(),
 * ternário, &&, template). Cada fundo com opacidade se combina com:
 *  - a cor de texto do próprio pedaço e as de pedaços posteriores que podem
 *    coexistir com ele (no cn/tailwind-merge a última vence);
 *  - sem cor própria, qualquer cor de texto de outro pedaço que possa coexistir
 *    e a herdada (a condicional pode faltar).
 * Dois pedaços em ramos diferentes do mesmo ternário nunca coexistem.
 * Camada que cobre (fixed ou absolute + inset-0) sem cor de texto não leva
 * texto: véu de dialog ou degradê decorativo (o texto fica nos irmãos ou nos
 * filhos, medidos no contexto dela).
 */
function paresDoElemento(pedacos: Pedaco[], herdados: string[] = ["foreground"]): string[] {
  const listas = pedacos.map((p) => p.texto.split(/\s+/).filter(Boolean));
  const todas = listas.flat();
  const temTexto = todas.some((c) => textosDe([c.replace(/^(?:[^:\s]+:)*/, "")]).length > 0);
  const cobre =
    (todas.includes("fixed") || todas.includes("absolute")) && todas.includes("inset-0");
  if (cobre && !temTexto) return [];
  const exclusivos = (i: number, j: number) =>
    pedacos[i].ramos.some(([no, ramo]) =>
      pedacos[j].ramos.some(([outro, r]) => outro === no && r !== ramo),
    );
  const textosDe2 = (i: number, filtro: (j: number) => boolean) =>
    listas.flatMap((l, j) => (j !== i && filtro(j) && !exclusivos(i, j) ? textosDe(l) : []));
  // há sempre uma cor de texto do próprio elemento? (num pedaço sem condição,
  // ou nos dois ramos de um mesmo ternário); senão a herdada também vale
  const comTexto = pedacos.filter((_, j) => textosDe(listas[j]).length > 0);
  const opcional = (p: Pedaco) => p.ramos.some(([, r]) => r === 0);
  const garantido =
    comTexto.some((p) => p.ramos.length === 0) ||
    comTexto.some(
      (p) =>
        !opcional(p) &&
        p.ramos.some(([no, r]) =>
          comTexto.some((q) => !opcional(q) && q.ramos.some(([o, s]) => o === no && s !== r)),
        ),
    );
  const pares = listas.flatMap((classes, i) => {
    // todas as cores de texto do pedaço: sem tailwind-merge, quem vence entre
    // duas text-* da mesma string é a ordem do CSS, não a da string
    const proprios = [...new Set(textosDe(classes))];
    const base = proprios.length
      ? [...proprios, ...textosDe2(i, (j) => j > i)]
      : [...new Set([...textosDe2(i, () => true), ...(garantido ? [] : herdados)])];
    return paresComEstado(classes, base);
  });
  return [...new Set(pares)];
}

/** Pares de UMA string de classes (sem ramos), com o texto herdado de fora. */
function paresDaClasse(classes: string, herdados?: string[]): string[] {
  return paresDoElemento([{ texto: classes, ramos: [] }], herdados);
}

/**
 * Fundos com opacidade de UMA lista de classes, cada um com as cores de texto
 * que valem junto dele, por estado: hover:bg-x/10 usa hover:text-y se houver
 * (senão a cor sem estado); uma cor de texto de estado sem fundo próprio nesse
 * estado (dark:text-white sobre bg-primary/10) também vale sobre os fundos.
 */
function paresComEstado(classes: string[], base: string[]): string[] {
  const itens = classes.map((c) => {
    const m = c.match(/^((?:[^:\s]+:)*)(.*)$/)!;
    return { pre: m[1], cls: m[2] };
  });
  const fundos = itens.flatMap(({ pre, cls }) => {
    // fundo com opacidade e cada parada de degradê com opacidade (from-/via-/to-):
    // o texto fica sobre cada trecho do degradê
    const m = cls.match(/^(?:bg|from|via|to)-([a-z0-9-]+)\/(\d+)$/);
    return m && TOKENS_DE_FUNDO.has(m[1]) ? [{ pre, f: `${m[1]}/${m[2]}` }] : [];
  });
  const textos = new Map<string, string>();
  for (const { pre, cls } of itens) {
    const m = cls.match(/^text-([a-z0-9-]+?)(?:\/(\d+))?$/);
    if (pre && m && m[1] in CLARO) textos.set(pre, m[2] ? `${m[1]}/${m[2]}` : m[1]);
  }
  const partes = (p: string) => p.split(":").filter(Boolean);
  const temFundo = (q: string) => itens.some((x) => x.pre === q && x.cls.startsWith("bg-"));
  return fundos.flatMap(({ pre, f }) => {
    // fundo ou cor de texto que só existe no tema escuro (dark:...): o par só
    // acontece no escuro e é medido só nele
    const escuro = (q: string) =>
      partes(pre).includes("dark") || partes(q).includes("dark") ? "#escuro" : "";
    // a cor de texto do mesmo estado do fundo é a mais específica e vence
    const exato = pre ? textos.get(pre) : undefined;
    const cand = new Map<string, string>(
      (exato ? [exato] : base).map((t) => [`${t}|${f}${escuro(pre)}`, t]),
    );
    if (!exato)
      for (const [q, t] of textos) {
        const contido = partes(q).every((x) => partes(pre).includes(x));
        if (contido || !temFundo(q)) cand.set(`${t}|${f}${escuro(q)}`, t);
      }
    return [...cand.keys()];
  });
}

/**
 * Os pedaços de texto de classes de uma expressão (string, template, ternário,
 * &&, cn(...)), na ordem do código, cada um com os ramos de ternário em que
 * está. Comentário e regex não são pedaços.
 */
function pedacosDaExpressao(no: ts.Node): Pedaco[] {
  const saida: Pedaco[] = [];
  const andar = (n: ts.Node, ramos: Array<[ts.Node, number]>) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      saida.push({ texto: n.text, ramos });
    } else if (ts.isTemplateExpression(n)) {
      saida.push({ texto: n.head.text, ramos });
      for (const s of n.templateSpans) {
        andar(s.expression, ramos);
        saida.push({ texto: s.literal.text, ramos });
      }
    } else if (ts.isConditionalExpression(n)) {
      andar(n.condition, ramos);
      andar(n.whenTrue, [...ramos, [n, 1]]);
      andar(n.whenFalse, [...ramos, [n, 2]]);
    } else if (
      ts.isBinaryExpression(n) &&
      [
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.QuestionQuestionToken,
      ].includes(n.operatorToken.kind)
    ) {
      // cond && "x": o lado direito pode não acontecer (ramo 0 = opcional)
      andar(n.left, ramos);
      andar(n.right, [...ramos, [n, 0]]);
    } else if (valoresDoMap(n)) {
      // s.cor dentro de [{ cor: "..." }, ...].map((s) => ...): cada valor da
      // lista é um ramo exclusivo (um item por vez)
      valoresDoMap(n)!.forEach((v, i) => saida.push({ texto: v, ramos: [...ramos, [n, i + 1]] }));
    } else ts.forEachChild(n, (c) => andar(c, ramos));
  };
  andar(no, []);
  return saida;
}

/**
 * Valores literais de `s.prop` quando `s` é o parâmetro de um `.map` chamado
 * sobre uma lista literal de objetos no próprio código ([{ prop: "..." }].map((s)
 * => ...)). Sem isso o fundo que vem do dado ficaria invisível para a varredura.
 */
function valoresDoMap(n: ts.Node): string[] | undefined {
  if (!ts.isPropertyAccessExpression(n) || !ts.isIdentifier(n.expression)) return undefined;
  const nome = n.expression.text;
  const prop = n.name.text;
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (!(ts.isArrowFunction(p) || ts.isFunctionExpression(p))) continue;
    const param = p.parameters[0];
    if (!param || !ts.isIdentifier(param.name) || param.name.text !== nome) continue;
    const chamada = p.parent;
    if (
      !ts.isCallExpression(chamada) ||
      !ts.isPropertyAccessExpression(chamada.expression) ||
      chamada.expression.name.text !== "map"
    )
      return undefined;
    const lista = listaLiteral(chamada.expression.expression);
    if (!lista) return undefined;
    const valores = lista.elements.map((el) => {
      if (!ts.isObjectLiteralExpression(el)) return undefined;
      const a = el.properties.find(
        (q): q is ts.PropertyAssignment => ts.isPropertyAssignment(q) && q.name.getText() === prop,
      );
      return a &&
        (ts.isStringLiteral(a.initializer) || ts.isNoSubstitutionTemplateLiteral(a.initializer))
        ? a.initializer.text
        : undefined;
    });
    return valores.every((v): v is string => v !== undefined) ? valores : undefined;
  }
  return undefined;
}

/** Tira `as const`, `satisfies T` e parênteses de uma expressão. */
const semTipo = (e: ts.Expression): ts.Expression =>
  ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isParenthesizedExpression(e)
    ? semTipo(e.expression)
    : e;

/** Inicializador da constante de topo `nome` no mesmo arquivo, sem tipo. */
function constanteDoArquivo(no: ts.Node, nome: string): ts.Expression | undefined {
  for (const st of no.getSourceFile().statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations)
      if (ts.isIdentifier(d.name) && d.name.text === nome && d.initializer)
        return semTipo(d.initializer);
  }
  return undefined;
}

/** Lista literal escrita ali ([...]) ou numa constante do arquivo (SEGMENTOS). */
function listaLiteral(e: ts.Expression): ts.ArrayLiteralExpression | undefined {
  const x = semTipo(e);
  if (ts.isArrayLiteralExpression(x)) return x;
  if (!ts.isIdentifier(x)) return undefined;
  const ini = constanteDoArquivo(x, x.text);
  return ini && ts.isArrayLiteralExpression(ini) ? ini : undefined;
}

/**
 * Valores possíveis de uma expressão de caminho: literal, constante do arquivo
 * (IMG), campo de um .map (seg.img, um por item), constante de objeto de outro
 * arquivo (MARKETING_IMAGES.X) e template com essas partes (cartesiano).
 * undefined quando alguma parte não resolve.
 */
function valoresDaExpressao(x: ts.Expression): string[] | undefined {
  const y = semTipo(x);
  if (ts.isStringLiteral(y) || ts.isNoSubstitutionTemplateLiteral(y)) return [y.text];
  if (ts.isIdentifier(y)) {
    const c = constanteDoArquivo(y, y.text);
    return c && (ts.isStringLiteral(c) || ts.isNoSubstitutionTemplateLiteral(c))
      ? [c.text]
      : undefined;
  }
  if (ts.isPropertyAccessExpression(y)) {
    const doMap = valoresDoMap(y);
    if (doMap) return doMap;
    if (ts.isIdentifier(y.expression)) {
      const v = valorDeConstante(y.expression.text, y.name.text);
      return v === undefined ? undefined : [v];
    }
    return undefined;
  }
  if (ts.isTemplateExpression(y)) {
    let saida = [y.head.text];
    for (const span of y.templateSpans) {
      const v = valoresDaExpressao(span.expression);
      if (!v) return undefined;
      saida = saida.flatMap((s) => v.map((t) => s + t + span.literal.text));
    }
    return saida;
  }
  return undefined;
}

const ATRIBUTOS_DE_FONTE = new Set(["src", "srcSet", "srcset", "poster"]);
const NOME_DE_IMAGEM = /[\w.-]+\.(?:webp|png|jpe?g|avif|gif|svg)\b/g;

/**
 * Nomes de arquivo de TODA fonte de imagem dentro dos nós (src, srcSet e poster
 * de img/ResponsiveImage/picture/video/source), cada atributo resolvido por
 * conta própria: um src dinâmico que não resolve falha alto, mesmo que outro
 * atributo ou outra tag da camada cite um arquivo. Imagem sem fonte também.
 */
function nomesDasFotos(nos: ts.Node[]): string[] {
  const nomes: string[] = [];
  const visitar = (n: ts.Node) => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      const abertura = ts.isJsxElement(n) ? n.openingElement : n;
      const tag = tagDe(abertura).nome;
      if (TAGS_DE_IMAGEM.has(tag) || tag === "source") {
        const fontes = abertura.attributes.properties.filter(
          (a): a is ts.JsxAttribute =>
            ts.isJsxAttribute(a) && ATRIBUTOS_DE_FONTE.has(a.name.getText()),
        );
        if (fontes.length === 0 && tag !== "picture")
          throw new Error(`camada de foto sem nome de arquivo (sem src): ${abertura.getText()}`);
        for (const f of fontes) {
          const ini = f.initializer;
          const valores = !ini
            ? undefined
            : ts.isStringLiteral(ini)
              ? [ini.text]
              : ts.isJsxExpression(ini) && ini.expression
                ? valoresDaExpressao(ini.expression)
                : undefined;
          // <ResponsiveImage src> vira <picture> com AVIF/WebP: as fontes que
          // o navegador escolhe de fato entram (mesma regra do componente)
          const efetivos =
            tag === "ResponsiveImage" && f.name.getText() === "src"
              ? valores?.flatMap((v) => {
                  const s = getPictureSources(v);
                  return [s.avif, s.webp, s.fallback].filter((x): x is string => !!x);
                })
              : valores;
          const achados = efetivos?.map((v) => v.match(NOME_DE_IMAGEM) ?? []);
          if (!achados || achados.some((a) => a.length === 0))
            throw new Error(`camada de foto sem nome de arquivo: ${f.getText().slice(0, 80)}`);
          nomes.push(...achados.flat());
        }
      }
    }
    ts.forEachChild(n, visitar);
  };
  nos.forEach(visitar);
  return nomes;
}

/**
 * Fotos irmãs, em fluxo, de um elemento que pinta a própria camada (o degradê
 * do cartão de segmento sobre a <img> do <Link>): entram na assinatura dele,
 * com cada fonte resolvida, para que trocar a foto exija conferir de novo.
 */
function fotosIrmas(no: ts.JsxElement | ts.JsxSelfClosingElement): ts.Node[] {
  const pai = no.parent;
  if (!ts.isJsxElement(pai)) return [];
  return pai.children.filter(
    (f): f is ts.JsxElement | ts.JsxSelfClosingElement =>
      f !== no &&
      (ts.isJsxElement(f) || ts.isJsxSelfClosingElement(f)) &&
      TAGS_DE_IMAGEM.has(tagDe(ts.isJsxElement(f) ? f.openingElement : f).nome),
  );
}

/** Contexto de fundo onde um elemento está. */
// fundos atrás do elemento (no escuro, fundosEscuro quando um dark:bg-X troca)
type Contexto = {
  fundos: string[];
  fundosEscuro?: string[];
  textos: string[];
  camada?: string;
  /** data-conferido do elemento que criou a camada (o seletor do e2e) */
  conferido?: string;
};
const PAGINA: Contexto = { fundos: ["background", "card"], textos: ["foreground"] };

type Ocorrencia = { chave: string; onde: string; contexto: Contexto };

/** Nome da tag JSX e o atributo className dela. */
const tagDe = (abertura: ts.JsxOpeningElement | ts.JsxSelfClosingElement) => ({
  nome: abertura.tagName.getText(),
  classe: abertura.attributes.properties.find(
    (a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === "className",
  ),
});

/** Valor literal de um atributo JSX (data-conferido="x"), ou undefined. */
const atributoLiteral = (
  abertura: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
  nome: string,
): string | undefined => {
  const attr = abertura.attributes.properties.find(
    (a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === nome,
  );
  return attr?.initializer && ts.isStringLiteral(attr.initializer)
    ? attr.initializer.text
    : undefined;
};

/** Pedaços do valor do className ("..." ou {expressão}). */
const pedacosDoAtributo = (attr?: ts.JsxAttribute): Pedaco[] =>
  !attr?.initializer
    ? []
    : ts.isStringLiteral(attr.initializer)
      ? [{ texto: attr.initializer.text, ramos: [] }]
      : pedacosDaExpressao(attr.initializer);

/**
 * Classe que pinta foto, textura ou degradê no fundo (Tailwind 3 e 4):
 * bg-gradient-*, bg-linear-*, bg-radial-*, bg-conic-*, bg-[url(...)],
 * bg-[linear-gradient(...)] e afins.
 */
const FUNDO_DE_IMAGEM =
  /^bg-(?:gradient|linear|radial|conic)\b|^bg-\[(?:url|(?:repeating-)?(?:linear|radial|conic)-gradient)/;

/**
 * O próprio elemento pinta foto/textura/degradê atrás do texto? Degradê feito só
 * de paradas de token (from-primary/10 to-primary/5) é calculável e não conta;
 * camada em ::before/::after (before:bg-...) conta.
 */
function pintaImagem(classes: string[]): { imagem: boolean; paradas: RegExpMatchArray[] } {
  const paradas = classes
    .map((c) => c.match(/^(?:from|via|to)-([a-z0-9-]+?)(?:\/(\d+))?$/))
    .filter((m): m is RegExpMatchArray => !!m);
  const proprio = classes.filter((c) => FUNDO_DE_IMAGEM.test(c));
  const pseudo = classes.some(
    (c) =>
      /^(?:before|after):/.test(c) && FUNDO_DE_IMAGEM.test(c.replace(/^(?:before|after):/, "")),
  );
  const degradeDeToken =
    proprio.length > 0 &&
    proprio.every((c) => /^bg-(?:gradient|linear|radial|conic)\b/.test(c)) &&
    paradas.length > 0 &&
    paradas.every((m) => TOKENS_DE_FUNDO.has(m[1]));
  return {
    imagem: pseudo || (proprio.length > 0 && !degradeDeToken),
    paradas: degradeDeToken ? paradas : [],
  };
}

/**
 * Assinatura de camadas de foto/textura: o markup delas e os bytes de cada
 * imagem citada. Foto sem nome de arquivo no markup (import) falha alto.
 */
function assinaturaDe(nos: ts.Node[]): string {
  const markup = nos.map((n) => n.getText().replace(/\s+/g, " "));
  const hash = createHash("sha1").update(markup.join("\n"));
  // fotos: cada fonte de imagem resolvida (nomesDasFotos falha se não der);
  // texturas: url(...) nas classes (bg-[url('/textures/x.png')])
  const urls = markup.flatMap((m) =>
    [...m.matchAll(/url\(\s*['"]?([^'")]+)/g)].flatMap((u) => u[1].match(NOME_DE_IMAGEM) ?? []),
  );
  for (const nome of [...nomesDasFotos(nos), ...urls]) {
    hash.update(nome);
    hash.update(bytesDoAsset(nome));
  }
  return hash.digest("hex").slice(0, 10);
}

/**
 * Valor literal de `OBJ.PROP` quando o src define `export const OBJ = { PROP:
 * "..." }` (as constantes de imagem do marketing).
 */
function valorDeConstante(obj: string, prop: string): string | undefined {
  for (const { fonte } of arquivosDoSrc()) {
    const ini = fonte.search(new RegExp(`\\bconst ${obj}\\s*(?::[^=]+)?=\\s*\\{`));
    if (ini < 0) continue;
    const corpo = fonte.slice(ini, fimDoObjeto(fonte, fonte.indexOf("{", ini)));
    const m = corpo.match(new RegExp(`\\b${prop}\\s*:\\s*["'\`]([^"'\`]+)["'\`]`));
    if (m) return m[1];
  }
  return undefined;
}

const fimDoObjeto = (fonte: string, abre: number) => {
  let nivel = 0;
  for (let i = abre; i < fonte.length; i++) {
    if (fonte[i] === "{") nivel++;
    else if (fonte[i] === "}" && --nivel === 0) return i + 1;
  }
  return fonte.length;
};

const TAGS_DE_IMAGEM = new Set(["img", "ResponsiveImage", "picture", "video"]);

/**
 * É uma camada de foto, degradê ou textura em absolute inset-0? Vale também o
 * invólucro absolute inset-0 que tem a foto dentro (<div class="absolute
 * inset-0"><ResponsiveImage .../><div class="... bg-gradient ..."/></div>).
 */
function ehCamadaDeImagem(no: ts.JsxElement | ts.JsxSelfClosingElement): boolean {
  const abertura = ts.isJsxElement(no) ? no.openingElement : no;
  const { nome, classe } = tagDe(abertura);
  const classes = pedacosDoAtributo(classe).flatMap((p) => p.texto.split(/\s+/));
  const cobre = classes.includes("absolute") && classes.includes("inset-0");
  if (!cobre) return false;
  if (TAGS_DE_IMAGEM.has(nome) || classes.some((c) => FUNDO_DE_IMAGEM.test(c))) return true;
  let temFoto = false;
  const andar = (n: ts.Node) => {
    if (temFoto) return;
    if (
      (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) &&
      TAGS_DE_IMAGEM.has(n.tagName.getText())
    )
      temFoto = true;
    else ts.forEachChild(n, andar);
  };
  if (ts.isJsxElement(no)) no.children.forEach(andar);
  return temFoto;
}

let indicePublic: Map<string, string[]> | undefined;
/**
 * Bytes de uma imagem citada por uma camada, achada pelo nome em public/.
 * Imagem que não existe ou nome ambíguo derruba a varredura: a assinatura da
 * conferência na tela tem de cobrir o arquivo de verdade.
 */
function bytesDoAsset(nome: string): Buffer {
  if (!indicePublic) {
    indicePublic = new Map();
    const varrer = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const caminho = join(dir, e.name);
        if (e.isDirectory()) varrer(caminho);
        else indicePublic!.set(e.name, [...(indicePublic!.get(e.name) ?? []), caminho]);
      }
    };
    varrer(join(RAIZ, "public"));
  }
  const achados = indicePublic.get(nome) ?? [];
  if (achados.length !== 1)
    throw new Error(`imagem da camada ${nome}: ${achados.length} arquivo(s) em public/`);
  return readFileSync(achados[0]);
}

/**
 * Contexto que um elemento passa aos filhos, a partir das classes dele e dos
 * filhos diretos que são camadas de foto.
 */
function contextoDosFilhos(no: ts.JsxElement, fora: Contexto): Contexto {
  const pedacos = pedacosDoAtributo(tagDe(no.openingElement).classe);
  const classes = pedacos.flatMap((p) => p.texto.split(/\s+/).filter(Boolean));
  // cor de texto que os filhos herdam: as do elemento (todas, contando ramos
  // condicionais e dark:text-X, que vale no escuro) ou, sem nenhuma, a de fora
  const proprios = [
    ...new Set([
      ...textosDe(classes),
      ...textosDe(classes.filter((c) => c.startsWith("dark:")).map((c) => c.slice(5))),
    ]),
  ];
  const textos = proprios.length ? proprios : fora.textos;
  // fundo sem estado vale nos dois temas; dark:bg-X troca só o do escuro. Com
  // fundo condicional (c ? "bg-black" : "bg-white"), cada ramo é um contexto
  // possível; se algum caminho fica sem fundo próprio, o de fora também vale
  const fundosCom = (prefixo: string): Array<RegExpMatchArray | undefined> => {
    const re = new RegExp(`^${prefixo}bg-([a-z0-9-]+)(?:/(\\d+))?$`);
    const achados = pedacos
      .map((p) => ({
        m: p.texto
          .split(/\s+/)
          .map((c) => c.match(re))
          .filter((m): m is RegExpMatchArray => !!m && TOKENS_DE_FUNDO.has(m[1]))
          .at(-1),
        ramos: p.ramos,
      }))
      .filter((x) => x.m);
    if (achados.length === 0) return [undefined];
    const fixo = achados.filter((x) => x.ramos.length === 0).at(-1);
    if (fixo) return [fixo.m];
    const cobreOsDois = achados.some(
      (x) =>
        !x.ramos.some(([, r]) => r === 0) &&
        x.ramos.some(([n, r]) =>
          achados.some((y) => y.ramos.some(([o, s]) => o === n && s !== r && s !== 0)),
        ),
    );
    return [...achados.map((x) => x.m), ...(cobreOsDois ? [] : [undefined])];
  };
  const fundos = fundosCom("");
  const escuros = fundosCom("dark:");
  const fundo = fundos.at(-1);
  // camadas: filhos diretos que cobrem o bloco com foto/textura (o elemento
  // inteiro, com o que tem dentro, entra na assinatura)
  const camadas: ts.Node[] = no.children.filter(
    (f): f is ts.JsxElement | ts.JsxSelfClosingElement =>
      (ts.isJsxElement(f) || ts.isJsxSelfClosingElement(f)) && ehCamadaDeImagem(f),
  );
  // degradê no próprio elemento feito só de tokens (from-primary/10 to-primary/5):
  // calculável, os filhos ficam sobre cada parada. Foto/textura no próprio
  // elemento (bg-[url(...)]), degradê sem token ou camada em ::before/::after:
  // o fundo dos filhos não sai do código
  const { imagem, paradas } = pintaImagem(classes);
  const paradasDeToken = paradas.length > 0;
  if (imagem) camadas.push(no.openingElement, ...fotosIrmas(no));
  if (camadas.length) return { fundos: [], textos, camada: assinaturaDe(camadas) };
  // sólido cobre o que está atrás; translúcido mistura com o de fora
  const sobre = (ms: Array<RegExpMatchArray | undefined>, atras: string[]) => [
    ...new Set(
      ms.flatMap((m) =>
        !m ? atras : !m[2] ? [m[1]] : atras.map((p) => `${m[1]}/${m[2]} sobre ${p}`),
      ),
    ),
  ];
  // degradê de tokens: cada parada é um fundo possível atrás dos filhos
  if (paradasDeToken) {
    if (fora.camada && paradas.some((m) => m[2])) return { ...fora, textos };
    return {
      fundos: sobre(paradas, fora.fundos),
      fundosEscuro: sobre(paradas, fora.fundosEscuro ?? fora.fundos),
      textos,
    };
  }
  // sobre foto, só um fundo sólido certo (em todo caminho) tira o "imagem"
  if (fora.camada && (fundos.length > 1 || !fundo || fundo[2])) return { ...fora, textos };
  // no escuro: dark:bg-X onde houver; nos caminhos sem ele, o fundo de sempre
  const doEscuro = escuros.flatMap((m) => (m === undefined ? fundos : [m]));
  return {
    fundos: sobre(fundos, fora.fundos),
    fundosEscuro: sobre(doEscuro, fora.fundosEscuro ?? fora.fundos),
    textos,
  };
}

/**
 * O elemento está dentro de algo aria-hidden="true" (moldura, logo decorativa)?
 * Logotipo e decoração não entram no mínimo de contraste (WCAG 1.4.3).
 */
function decorativo(no: ts.Node): boolean {
  for (let p: ts.Node | undefined = no; p; p = p.parent) {
    const abertura = ts.isJsxElement(p)
      ? p.openingElement
      : ts.isJsxSelfClosingElement(p)
        ? p
        : null;
    if (!abertura) continue;
    const oculto = abertura.attributes.properties.some(
      (a) =>
        ts.isJsxAttribute(a) &&
        a.name.getText() === "aria-hidden" &&
        (a.initializer?.getText() === '"true"' || a.initializer?.getText() === "{true}"),
    );
    if (oculto) return true;
  }
  return false;
}

/** Pares de UM arquivo, cada um no contexto em que aparece. */
function paresDaFonte(fonte: string, arquivo: string): Ocorrencia[] {
  const origem = ts.createSourceFile(
    arquivo,
    fonte,
    ts.ScriptTarget.Latest,
    true,
    arquivo.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const saida: Ocorrencia[] = [];
  const anotar = (no: ts.Node, chaves: string[], contexto: Contexto) => {
    const linha = origem.getLineAndCharacterOfPosition(no.getStart()).line + 1;
    for (const chave of chaves) saida.push({ chave, onde: `${arquivo}:${linha}`, contexto });
  };
  const comFundo = /\b(?:bg|from|via|to)-[a-z0-9-]+\/\d+/;
  // a mesma camada (markup e fotos) em outro arquivo é outra conferência: o
  // e2e mede a página registrada, não a outra que passa a usar o bloco
  const doArquivo = (camada: string) =>
    createHash("sha1").update(`${arquivo}\n${camada}`).digest("hex").slice(0, 10);
  const andar = (no: ts.Node, ctx: Contexto) => {
    if (ts.isJsxElement(no) || ts.isJsxSelfClosingElement(no)) {
      const abertura = ts.isJsxElement(no) ? no.openingElement : no;
      const { nome, classe } = tagDe(abertura);
      // tag HTML sem filhos que não é campo (span, div, i...) não desenha texto
      // sobre o próprio fundo (barra, ponto, linha decorativa)
      const intrinseca = nome.replace(/^motion\./, "");
      const semTexto =
        SEM_TEXTO.has(nome) ||
        (ts.isJsxSelfClosingElement(no) &&
          /^[a-z]/.test(intrinseca) &&
          !["input", "textarea", "select"].includes(intrinseca));
      const pedacos = pedacosDoAtributo(classe);
      const classes = pedacos.flatMap((p) => p.texto.split(/\s+/).filter(Boolean));
      // as classes do próprio elemento ficam sobre o contexto de fora; se o
      // próprio elemento pinta foto/textura (bg-[url(...)]), sobre ela
      const propria = pintaImagem(classes).imagem
        ? {
            fundos: [],
            textos: ctx.textos,
            camada: doArquivo(assinaturaDe([abertura, ...fotosIrmas(no)])),
            conferido: atributoLiteral(abertura, "data-conferido"),
          }
        : ctx;
      if (classe && !semTexto) anotar(classe, paresDoElemento(pedacos, propria.textos), propria);
      const doComponente = CLASSES_DE_COMPONENTE.get(nome);
      if (doComponente) anotar(abertura, paresDaClasse(doComponente.classes, ctx.textos), ctx);
      const filhos = ts.isJsxElement(no) ? contextoDosFilhos(no, ctx) : propria;
      // camada nova neste elemento (a de fora já vem com o arquivo)
      const dentro =
        ts.isJsxElement(no) && filhos.camada && filhos.camada !== ctx.camada
          ? {
              ...filhos,
              camada: doArquivo(filhos.camada),
              conferido: atributoLiteral(abertura, "data-conferido"),
            }
          : filhos;
      // texto declarado sobre foto/textura (text-white, text-white/80): o fundo
      // real não sai do código, então a cor do texto também pede conferência
      // a cor de texto do elemento fica sobre o fundo dele mesmo (o contexto
      // que ele passa aos filhos): a caixa branca de busca do hero não é foto
      const sobreFoto = dentro.camada ? dentro : undefined;
      // e o elemento que tem texto direto (mesmo sem cor própria: herda a de
      // fora) também: o título sem classe de cor sobre a foto entra na conta
      const temTextoDireto =
        ts.isJsxElement(no) &&
        !decorativo(no) &&
        no.children.some(
          (f) =>
            (ts.isJsxText(f) && f.text.trim() !== "") ||
            (ts.isJsxExpression(f) && !!f.expression && !ts.isJsxElement(f.expression)),
        );
      const declarados = [...new Set(textosDe(classes))];
      if (!semTexto && sobreFoto && (declarados.length > 0 || temTextoDireto))
        anotar(
          classe ?? abertura,
          (declarados.length ? declarados : dentro.textos).map((t) => `${t}|`),
          sobreFoto,
        );
      for (const a of abertura.attributes.properties)
        if (a !== classe) ts.forEachChild(a, (c) => andar(c, ctx));
      if (ts.isJsxElement(no)) for (const f of no.children) andar(f, dentro);
      return;
    }
    // cn(...) / clsx(...) fora de className: um elemento só
    if (
      ts.isCallExpression(no) &&
      ts.isIdentifier(no.expression) &&
      ["cn", "clsx"].includes(no.expression.text)
    ) {
      const pedacos = no.arguments.flatMap((a) => pedacosDaExpressao(a));
      if (pedacos.some((p) => comFundo.test(p.texto)))
        anotar(no, paresDoElemento(pedacos, ctx.textos), ctx);
      return;
    }
    // template ou string solta com fundo (const classes = `...`, cva, mapas)
    if (
      ts.isTemplateExpression(no) ||
      ts.isNoSubstitutionTemplateLiteral(no) ||
      ts.isStringLiteral(no)
    ) {
      const pedacos = pedacosDaExpressao(no);
      if (pedacos.some((p) => comFundo.test(p.texto)))
        anotar(no, paresDoElemento(pedacos, ctx.textos), ctx);
      return;
    }
    ts.forEachChild(no, (c) => andar(c, ctx));
  };
  andar(origem, PAGINA);
  return saida;
}

/**
 * Templates com nome de classe montado (bg-${x}, text-${x}; o Tailwind nem
 * gera a classe) ou com text-white/black sem nenhum fundo próprio completo (o
 * fundo vem todo do ${...}): devolve as linhas.
 */
function templatesSuspeitos(fonte: string, arquivo: string): string[] {
  const origem = ts.createSourceFile(
    arquivo,
    fonte,
    ts.ScriptTarget.Latest,
    true,
    // .ts lido como TS: <T>x e (<T,>() => ...) não viram JSX
    arquivo.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const achados: string[] = [];
  const andar = (no: ts.Node) => {
    if (ts.isTemplateExpression(no)) {
      const fixos = [no.head.text, ...no.templateSpans.map((s) => s.literal.text)];
      const montado = [
        no.head.text,
        ...no.templateSpans.slice(0, -1).map((s) => s.literal.text),
      ].some((t) => /(^|\s)(?:[^:\s]+:)*(?:bg|text)-[a-z0-9-]*$/.test(t));
      const classes = pedacosDaExpressao(no).flatMap((p) => p.texto.split(/\s+/));
      // text-white/black com ou sem estado e opacidade (hover:text-white, text-white/90)
      const fixa = classes.some((c) => /^(?:[^:\s]+:)*text-(?:white|black)(?:\/\d+)?$/.test(c));
      const fundoProprio = classes.some((c) =>
        /^(?:[^:\s]+:)*bg-[a-z0-9-]*[a-z0-9](?:\/\d+)?$/.test(c),
      );
      if (montado || (fixa && !fundoProprio && fixos.length > 0))
        achados.push(`${arquivo}:${origem.getLineAndCharacterOfPosition(no.getStart()).line + 1}`);
    }
    // cn(tier.color, "text-white"): o mesmo defeito, com o fundo numa variável
    if (
      ts.isCallExpression(no) &&
      ts.isIdentifier(no.expression) &&
      ["cn", "clsx"].includes(no.expression.text)
    ) {
      const classes = no.arguments
        .flatMap((a) => pedacosDaExpressao(a))
        .flatMap((p) => p.texto.split(/\s+/));
      const fixa = classes.some((c) => /^(?:[^:\s]+:)*text-(?:white|black)(?:\/\d+)?$/.test(c));
      const fundoProprio = classes.some((c) =>
        /^(?:[^:\s]+:)*bg-[a-z0-9-]*[a-z0-9](?:\/\d+)?$/.test(c),
      );
      // algum argumento que não é texto (variável, propriedade, chamada)
      const deFora = no.arguments.some((a) => pedacosDaExpressao(a).length === 0);
      if (fixa && !fundoProprio && deFora)
        achados.push(`${arquivo}:${origem.getLineAndCharacterOfPosition(no.getStart()).line + 1}`);
    }
    ts.forEachChild(no, andar);
  };
  andar(origem);
  return achados;
}

/**
 * O <Card> de base pinta o próprio fundo no escuro (dark:bg-surface/50 em
 * ui/card.tsx). Quem passa um fundo sólido de token que NÃO muda com o tema
 * (bg-nivel-prata, bg-marinho...) e a cor de texto que combina com ele precisa
 * repetir o fundo com dark:bg-...: senão, no escuro, o cn() mantém o
 * dark:bg-surface/50 e o texto fica sobre o cartão escuro (marinho sobre
 * marinho, 1,01:1 no e2e axe-cliente em /app/fidelidade). A classe que vem do
 * dado (${cor.fundo}) é resolvida pelos valores literais da propriedade no
 * próprio arquivo ({ fundo: "..." }). Devolve as linhas.
 */
function cardsSemFundoNoEscuro(fonte: string, arquivo: string): string[] {
  const origem = ts.createSourceFile(
    arquivo,
    fonte,
    ts.ScriptTarget.Latest,
    true,
    arquivo.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  // valores literais de cada propriedade de objeto no arquivo ({ fundo: "..." })
  const porPropriedade = new Map<string, string[]>();
  const juntar = (no: ts.Node) => {
    if (
      ts.isPropertyAssignment(no) &&
      (ts.isIdentifier(no.name) || ts.isStringLiteral(no.name)) &&
      (ts.isStringLiteral(no.initializer) || ts.isNoSubstitutionTemplateLiteral(no.initializer))
    ) {
      const lista = porPropriedade.get(no.name.text) ?? [];
      lista.push(no.initializer.text);
      porPropriedade.set(no.name.text, lista);
    }
    ts.forEachChild(no, juntar);
  };
  juntar(origem);
  // fundo sólido de token com o mesmo valor nos dois temas (nivel-*, marinho...)
  const fixoNosDoisTemas = (c: string) => {
    const m = c.match(/^bg-([a-z0-9-]+)$/);
    return (
      !!m &&
      !["transparent", "white", "black"].includes(m[1]) &&
      m[1] in CLARO &&
      resolver(CLARO, m[1]) === resolver(ESCURO, m[1])
    );
  };
  const achados: string[] = [];
  const andar = (no: ts.Node) => {
    const abertura = ts.isJsxElement(no)
      ? no.openingElement
      : ts.isJsxSelfClosingElement(no)
        ? no
        : null;
    if (abertura && abertura.tagName.getText() === "Card") {
      const attr = tagDe(abertura).classe;
      const classesDe = (t: string) => t.split(/\s+/).filter(Boolean);
      const temEscuro = (cs: string[]) => cs.some((c) => c.startsWith("dark:bg-"));
      // as classes escritas no próprio className valem juntas
      const proprias = pedacosDoAtributo(attr).flatMap((p) => classesDe(p.texto));
      // ${x.prop} e ${x[...].prop}: cada valor literal de prop no arquivo é uma escolha
      // possível (um nível, um estado) e precisa trazer o próprio dark:bg-, sem contar
      // com o dos vizinhos
      const doDado: string[][] = [];
      const acessos = (n: ts.Node) => {
        if (ts.isPropertyAccessExpression(n))
          doDado.push(...(porPropriedade.get(n.name.text) ?? []).map(classesDe));
        ts.forEachChild(n, acessos);
      };
      if (attr?.initializer) acessos(attr.initializer);
      const defeito =
        !temEscuro(proprias) &&
        [proprias, ...doDado].some((cs) => cs.some(fixoNosDoisTemas) && !temEscuro(cs));
      if (defeito)
        achados.push(`${arquivo}:${origem.getLineAndCharacterOfPosition(no.getStart()).line + 1}`);
    }
    ts.forEachChild(no, andar);
  };
  andar(origem);
  return achados;
}

/** Arquivos .ts/.tsx do src, com o caminho relativo. */
function arquivosDoSrc(): Array<{ arquivo: string; fonte: string }> {
  const saida: Array<{ arquivo: string; fonte: string }> = [];
  const varrer = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const caminho = join(dir, e.name);
      if (e.isDirectory()) varrer(caminho);
      else if (/\.(tsx|ts)$/.test(e.name))
        saida.push({
          arquivo: relative(RAIZ, caminho).replace(/\\/g, "/"),
          fonte: readFileSync(caminho, "utf8"),
        });
    }
  };
  varrer(join(RAIZ, "src"));
  return saida;
}

let cache: Ocorrencia[] | undefined;
const ocorrencias = () =>
  (cache ??= arquivosDoSrc().flatMap(({ arquivo, fonte }) => paresDaFonte(fonte, arquivo)));

/** "texto|fundo[#escuro]" em partes. */
function partesDaChave(chave: string) {
  const soEscuro = chave.endsWith("#escuro");
  const [texto, fundo] = chave.replace("#escuro", "").split("|");
  return { texto, fundo, soEscuro, par: `${texto}|${fundo}` };
}

/**
 * Falhas de UMA ocorrência no contexto dela (vazio = passa): calcula a razão
 * nos temas e fundos em que o par aparece; sobre foto, exige a conferência.
 */
function falhasDe(o: Ocorrencia): string[] {
  const { texto, fundo, soEscuro, par } = partesDaChave(o.chave);
  if (o.contexto.camada) {
    // a conferência é do BLOCO: o elemento da camada leva data-conferido="id",
    // o e2e seleciona por ele e mede todo texto de dentro (texto novo também,
    // com o mínimo pelo tamanho da fonte); aqui, o id liga a entrada à camada
    const { camada, conferido: id } = o.contexto;
    if (!id) return [`sobre foto/textura sem data-conferido no elemento da camada ${camada}`];
    const c = CONFERIDOS_NA_TELA.find((x) => x.modo === "bloco" && x.id === id);
    if (!c) return [`sobre foto/textura sem conferência na tela: bloco "${id}" (camada ${camada})`];
    if (c.camada === undefined)
      return [`bloco "${id}" registrado sem camada; no código, ${camada}`];
    if (c.camada !== camada)
      return [`bloco "${id}" conferido com a camada ${c.camada}; no código, ${camada}`];
    if (!c.chaves?.includes(par)) return [`${par} não conferido no bloco "${id}"`];
    return [];
  }
  const temas = soEscuro
    ? [["escuro", ESCURO] as const]
    : ([
        ["claro", CLARO],
        ["escuro", ESCURO],
      ] as const);
  const falhas: string[] = [];
  for (const [nome, tema] of temas)
    for (const atras of nome === "escuro"
      ? (o.contexto.fundosEscuro ?? o.contexto.fundos)
      : o.contexto.fundos) {
      try {
        const r = razao(tema, ...textoSobre(texto, `${fundo} sobre ${atras}`));
        if (r < 4.5) falhas.push(`${nome} sobre ${atras}: ${r.toFixed(2)}:1`);
      } catch (erro) {
        falhas.push(`${nome} sobre ${atras}: ${(erro as Error).message}`);
      }
    }
  return falhas;
}

/** Resumo de uma ocorrência para os testes: "texto|fundo@contexto". */
const resumo = (o: Ocorrencia) =>
  `${o.chave}@${o.contexto.camada ? "imagem" : o.contexto.fundos.join("+")}`;
const resumos = (fonte: string) => paresDaFonte(fonte, "src/x.tsx").map(resumo).sort();

describe("contraste AA dos tokens de cor", () => {
  for (const [nomeTema, tema] of [
    ["claro", CLARO],
    ["escuro", ESCURO],
  ] as const) {
    it.each(PARES)(`${nomeTema}: --%s sobre --%s ≥ %s:1`, (texto, fundo, minimo) => {
      const r = razao(tema, texto, fundo);
      expect(r, `${texto}/${fundo} = ${r.toFixed(3)}:1`).toBeGreaterThanOrEqual(minimo);
    });
    it.each(TEXTOS_EM_BLOCO)(
      `${nomeTema}, dentro de um bloco: texto --%s sobre bg-%s ≥ 4,5:1`,
      (texto, base) => {
        const r = razao(tema, `${texto} sobre ${base}`, base);
        expect(r, `${texto} sobre ${base} = ${r.toFixed(3)}:1`).toBeGreaterThanOrEqual(4.5);
      },
    );
  }

  it("todo texto sobre bg-token/NN do src passa 4,5:1 no contexto em que aparece", () => {
    // piso: a varredura não pode zerar calada
    expect(ocorrencias().length).toBeGreaterThan(150);
    for (const arquivo of [
      "src/routes/faq.tsx",
      "src/routes/index.tsx",
      "src/components/ui/button-variants.ts",
    ])
      expect(
        ocorrencias().some((o) => o.onde.startsWith(`${arquivo}:`)),
        arquivo,
      ).toBe(true);
    const falhas = ocorrencias().flatMap((o) =>
      falhasDe(o).map((f) => `${o.chave} em ${o.onde}: ${f}`),
    );
    expect(
      [...new Set(falhas)],
      "Corrija o par, ou, sobre foto/textura, confira na tela e registre em CONFERIDOS_NA_TELA.",
    ).toEqual([]);
  }, 60_000); // ler o src pelo volume montado do contêiner leva ~10 s

  it("o seletor do rodapé é reconhecido onde quer que o footer esteja no seletor", () => {
    for (const s of [
      "footer a",
      "body footer a",
      "div > footer a",
      "footer ul a, footer a[href^='mailto:']",
      "a, footer a",
    ])
      expect(ehDoRodape(s), s).toBe(true);
    for (const s of [".footer a", "#footer a", "footer-x a", "a[href*='footer']", "section a"])
      expect(ehDoRodape(s), s).toBe(false);
  });

  it("cada conferência na tela tem medida válida e existe de fato no lugar dito", () => {
    for (const c of CONFERIDOS_NA_TELA) {
      if (c.camada === undefined) {
        // só o rodapé fica fora de qualquer bloco com foto: nada de assinatura nem de cores a cruzar
        // com o src. Um elemento sobre foto, ou um bloco, sem camada deixaria a foto sem prender
        expect(c.modo, `${c.seletor}: sem camada só no modo elemento`).toBe("elemento");
        expect(
          [c.fimDaPagina, ehDoRodape(c.seletor)],
          `${c.seletor}: sem camada só o rodapé (fimDaPagina e seletor do footer)`,
        ).toEqual([true, true]);
        expect(c.chaves ?? [], `${c.seletor}: sem camada não há cores a cruzar`).toEqual([]);
      } else {
        expect(c.camada, "assinatura da camada").toMatch(/^[0-9a-f]{10}$/);
        expect(c.chaves?.length ?? 0, `${c.seletor}: cores conferidas`).toBeGreaterThan(0);
      }
      // bloco: seletor é o data-conferido do elemento da camada; a pior razão
      // pode ser de texto grande (3:1), e o e2e aplica 4,5 a cada texto comum.
      // elemento: o mínimo da entrada vale para a pior razão registrada
      if (c.modo === "bloco") {
        expect(c.id, `${c.seletor}: id do bloco`).toMatch(/^[a-z0-9-]+$/);
        expect(c.seletor).toBe(`[data-conferido="${c.id}"]`);
      }
      const piso = c.modo === "elemento" ? (c.minimo ?? 4.5) : 3;
      for (const r of Object.values(c.medidas).flatMap((m) => [m.claro, m.escuro])) {
        expect(Number.isFinite(r), c.seletor).toBe(true);
        expect(r, c.seletor).toBeGreaterThanOrEqual(piso);
        expect(r).toBeLessThanOrEqual(21);
      }
    }
    // toda cor registrada aparece de fato sobre a camada dita
    const sem = CONFERIDOS_NA_TELA.flatMap((c) =>
      (c.chaves ?? [])
        .filter(
          (k) =>
            !ocorrencias().some(
              (o) => partesDaChave(o.chave).par === k && o.contexto.camada === c.camada,
            ),
        )
        .map((k) => `${k} na camada ${c.camada} (${c.pagina} ${c.seletor})`),
    );
    expect(sem).toEqual([]);
  }, 60_000);

  it("os componentes com classe própria: a tabela diz o que o componente escreve, e o uso sobre foto pede conferência", () => {
    for (const [nome, { arquivo, classes }] of CLASSES_DE_COMPONENTE) {
      const fonte = readFileSync(join(RAIZ, arquivo), "utf8");
      expect(fonte, `${nome}: as classes da tabela não estão em ${arquivo}`).toContain(
        `"${classes}"`,
      );
      expect(fonte, nome).toMatch(new RegExp(`export function ${nome}\\b`));
    }
    // sobre textura, o uso do componente vira o par do botão na camada
    expect(
      resumos(
        `<section data-conferido="x" className="relative bg-primary">
           <div className="absolute inset-0 opacity-10 bg-[url('/textures/cubes.png')]" />
           <BotaoTestarGratis icone />
         </section>`,
      ),
    ).toContain("gold-foreground|gold/90@imagem");
    // fora de bloco, sobre a página
    expect(resumos(`<div><BotaoTestarGratis /></div>`)).toEqual([
      "gold-foreground|gold/90@background+card",
    ]);
  });

  it("<Card> com fundo sólido que não muda com o tema também troca o do escuro (o Card pinta dark:bg-surface/50)", () => {
    // a premissa: o Card de base pinta o próprio fundo no escuro
    expect(readFileSync(join(RAIZ, "src/components/ui/card.tsx"), "utf8")).toMatch(
      /dark:bg-surface\/50/,
    );
    const achados = arquivosDoSrc().flatMap(({ arquivo, fonte }) =>
      cardsSemFundoNoEscuro(fonte, arquivo),
    );
    expect(
      achados,
      "Repita o fundo com dark:bg-<token> no <Card> (ou no dado que o pinta), como COR_DO_NIVEL.",
    ).toEqual([]);
    const c = (fonte: string) => cardsSemFundoNoEscuro(fonte, "src/x.tsx").length;
    // o defeito do e2e: o fundo vem do dado, sem o dark:bg-
    expect(
      c(
        'const COR = { prata: { fundo: "bg-nivel-prata", texto: "text-marinho" } };\n' +
          "const a = <Card className={`p-6 ${COR.prata.fundo} ${COR.prata.texto}`} />;",
      ),
    ).toBe(1);
    expect(
      c(
        'const COR = { prata: { fundo: "bg-nivel-prata dark:bg-nivel-prata" } };\n' +
          "const a = <Card className={`p-6 ${COR.prata.fundo}`} />;",
      ),
    ).toBe(0);
    // um nível sem o dark:bg- reprova, mesmo com os outros certos
    expect(
      c(
        'const COR = { a: { fundo: "bg-nivel-prata dark:bg-nivel-prata" }, b: { fundo: "bg-nivel-ouro" } };\n' +
          "const a = <Card className={`p-6 ${COR.a.fundo}`} />;",
      ),
    ).toBe(1);
    expect(c('const a = <Card className="bg-marinho text-white" />;')).toBe(1);
    expect(c('const a = <Card className="bg-marinho dark:bg-marinho text-white" />;')).toBe(0);
    // fundo de tema (muda no escuro) e translúcido não são este defeito
    expect(c('const a = <Card className="bg-surface p-4" />;')).toBe(0);
    expect(c('const a = <Card className="bg-nivel-prata/10" />;')).toBe(0);
  }, 60_000); // varre o src inteiro pelo parser, como os vizinhos

  it("className montado com ${...} não fixa text-white / text-black nem monta nome de classe", () => {
    // `${cls.color} text-white` somava branco a qualquer fundo da variável (o
    // selo do Growth dava 3,11:1): o fundo e a cor do texto andam juntos no dado
    const achados = arquivosDoSrc().flatMap(({ arquivo, fonte }) =>
      templatesSuspeitos(fonte, arquivo),
    );
    expect(
      achados,
      "Leve a cor do texto junto com o fundo no dado (como COR_DO_NIVEL e classify), com nomes de classe inteiros.",
    ).toEqual([]);
    const t = (s: string) => templatesSuspeitos(s, "src/x.tsx").length;
    expect(t("const a = `${cor} text-white`;")).toBe(1);
    expect(t("const a = `bg-${token}/10 text-white`;")).toBe(1);
    expect(t("const a = `p-1 text-${tom}`;")).toBe(1);
    expect(t("const a = `${cls.bg} hover:text-white`;")).toBe(1);
    expect(t("const a = `${cls.bg} text-white/90`;")).toBe(1);
    expect(t('const a = cn(tier.color, "text-white");')).toBe(1);
    expect(t('const a = cn("bg-marinho", ativo && "text-white");')).toBe(0);
    expect(t('const a = `p-4 bg-marinho ${ativo ? "text-white" : ""}`;')).toBe(0);
    expect(t("const a = `${x}px`; // text-white")).toBe(0);
  }, 60_000);

  it("o contexto sai da árvore JSX: bloco sólido, translúcido, herança e foto", () => {
    // bloco sólido com cor de texto; bloco dourado sem cor própria herda a do pai
    expect(
      resumos(
        '<div className="bg-primary p-4 text-primary-foreground"><span className="bg-primary-foreground/10">a</span>' +
          '<section className="bg-gold"><i className="hover:bg-white/10">x</i></section></div>' +
          '<span className="bg-primary-foreground/10">b</span><b className="hover:bg-primary">c</b>',
      ),
    ).toEqual([
      "foreground|primary-foreground/10@background+card",
      "primary-foreground|primary-foreground/10@primary",
      "primary-foreground|white/10@gold",
    ]);
    // dark:bg-X troca o fundo só do escuro: o par branco sobre white/10 passa no
    // escuro (sobre preto) e reprova no claro (sobre branco)
    const [o] = paresDaFonte(
      '<div className="bg-white dark:bg-black"><a className="bg-white/10 text-white">x</a></div>',
      "src/x.tsx",
    );
    expect([o.contexto.fundos, o.contexto.fundosEscuro]).toEqual([["white"], ["black"]]);
    expect(falhasDe(o).every((f) => f.startsWith("claro"))).toBe(true);
    expect(falhasDe(o).length).toBeGreaterThan(0);
    // degradê de tokens no contêiner: o filho fica sobre cada parada
    // (as primeiras ocorrências são as paradas da própria seção sobre a página)
    const grad = paresDaFonte(
      '<section className="bg-gradient-to-br from-primary/10 to-primary/5"><p className="bg-primary/10 text-primary">x</p></section>',
      "src/x.tsx",
    ).find((o) => o.chave === "primary|primary/10")!;
    expect(grad.contexto.camada).toBeUndefined();
    expect(grad.contexto.fundos.sort()).toEqual([
      "primary/10 sobre background",
      "primary/10 sobre card",
      "primary/5 sobre background",
      "primary/5 sobre card",
    ]);
    // textura no próprio contêiner ou em ::before: o fundo não sai do código
    for (const classe of ["bg-[url('/textures/carbon-fibre.png')]", "before:bg-gradient-to-r"])
      expect(
        paresDaFonte(
          `<div className="${classe}"><a className="bg-white/10 text-white">x</a></div>`,
          "src/x.tsx",
        )[0].contexto.camada,
        classe,
      ).toMatch(/^[0-9a-f]{10}$/);
    // fundo condicional no contêiner: cada ramo é um contexto possível
    const [cond] = paresDaFonte(
      '<div className={escuro ? "bg-black" : "bg-white"}><a className="bg-white/10 text-white">x</a></div>',
      "src/x.tsx",
    );
    expect(cond.contexto.fundos.sort()).toEqual(["black", "white"]);
    expect(falhasDe(cond).length).toBeGreaterThan(0); // branco sobre o ramo branco reprova
    // só um ramo com fundo: o de fora também vale
    const [meio] = paresDaFonte(
      '<div className={ativo ? "bg-black" : ""}><a className="bg-white/10 text-white">x</a></div>',
      "src/x.tsx",
    );
    expect(meio.contexto.fundos.sort()).toEqual(["background", "black", "card"]);
    // translúcido com filhos (menu de tela cheia): o filho fica sobre a mistura
    expect(
      resumos(
        '<div className="fixed inset-0 bg-black/80"><nav><a className="hover:bg-white/10">x</a></nav></div>',
      ),
    ).toEqual(["foreground|white/10@black/80 sobre background+black/80 sobre card"]);
    // foto como filho direto: o irmão fica "sobre imagem"; sem foto, sobre a cor
    const foto =
      '<section className="bg-marinho text-white"><img src="/textures/carbon-fibre.png" className="absolute inset-0" />' +
      '<a className="hover:bg-white/10">x</a></section>';
    // o par e a cor de texto da seção (text-white) ficam sobre a foto
    expect(resumos(foto)).toEqual([
      "white|@imagem", // a seção (text-white)
      "white|@imagem", // o texto do link, herdado
      "white|white/10@imagem",
    ]);
    expect(
      resumos(
        '<section className="bg-marinho text-white"><a className="hover:bg-white/10">y</a></section>',
      ),
    ).toEqual(["white|white/10@marinho"]);
    // mudou a opacidade da camada: assinatura diferente
    const camada = (s: string) => paresDaFonte(s, "src/x.tsx")[0].contexto.camada;
    expect(camada(foto)).toMatch(/^[0-9a-f]{10}$/);
    expect(camada(foto.replace("absolute inset-0", "absolute inset-0 opacity-40"))).not.toBe(
      camada(foto),
    );
    // degradê próprio sobre a <img> irmã em fluxo (cartão de segmento): a foto,
    // resolvida pelo template e pelos itens do .map, entra na assinatura
    const cartao = (img: string) =>
      `const IMG = "/marketing/brizu"; const L = [{ img: "${img}" }] as const;\n` +
      "const x = L.map((s) => <a><img src={`${IMG}/${s.img}.webp`} />" +
      '<span className="absolute bg-gradient-to-t from-black/85 to-transparent text-white">t</span></a>);';
    const camadaDoCartao = (img: string) =>
      paresDaFonte(cartao(img), "src/x.tsx").find((o) => o.contexto.camada)?.contexto.camada;
    expect(camadaDoCartao("barbearia")).toMatch(/^[0-9a-f]{10}$/);
    expect(camadaDoCartao("salao")).not.toBe(camadaDoCartao("barbearia"));
    // src que não resolve: falha alta, não assina só o degradê
    expect(() =>
      paresDaFonte(cartao("barbearia").replace("${s.img}", "${s.outra}"), "src/x.tsx"),
    ).toThrow(/sem nome de arquivo/);
    // o mesmo bloco em outro arquivo: outra camada (outra página a conferir)
    expect(paresDaFonte(foto, "src/y.tsx")[0].contexto.camada).not.toBe(camada(foto));
    // dentro da camada, os filhos não mudam a assinatura (é a mesma conferência)
    const [secao, link] = paresDaFonte(foto, "src/x.tsx");
    expect(link.contexto.camada).toBe(secao.contexto.camada);
    // sem data-conferido no elemento da camada, o par sobre foto reprova
    expect(falhasDe(secao)[0]).toMatch(/sem data-conferido/);
    // com o id: só passa com a conferência DO BLOCO, da mesma camada e da cor
    const comId = foto.replace("<section ", '<section data-conferido="bloco-x" ');
    const [secaoId, linkId] = paresDaFonte(comId, "src/x.tsx");
    expect(secaoId.contexto.conferido).toBe("bloco-x");
    expect(linkId.contexto.conferido).toBe("bloco-x");
    expect(falhasDe(secaoId)[0]).toMatch(/sem conferência na tela: bloco "bloco-x"/);
    const entrada = {
      id: "bloco-x",
      camada: secaoId.contexto.camada!,
      chaves: ["white|"],
      modo: "bloco" as const,
      medidas: { desktop: { claro: 5, escuro: 5 }, celular: { claro: 5, escuro: 5 } },
      pagina: "/x",
      seletor: '[data-conferido="bloco-x"]',
    };
    const registrados = CONFERIDOS_NA_TELA.length;
    try {
      // só de elemento (seletor estreito) não basta
      CONFERIDOS_NA_TELA.push({ ...entrada, modo: "elemento", minimo: 4.5 });
      expect(falhasDe(secaoId)[0]).toMatch(/sem conferência na tela/);
      CONFERIDOS_NA_TELA.length = registrados;
      // bloco com outra camada (o seletor aponta para outra foto) reprova
      CONFERIDOS_NA_TELA.push({ ...entrada, camada: "0000000000" });
      expect(falhasDe(secaoId)[0]).toMatch(/conferido com a camada 0000000000/);
      CONFERIDOS_NA_TELA.length = registrados;
      // bloco sem camada (só o elemento do rodapé pode não ter) não prende foto nenhuma
      CONFERIDOS_NA_TELA.push({ ...entrada, camada: undefined });
      expect(falhasDe(secaoId)[0]).toMatch(/registrado sem camada/);
      CONFERIDOS_NA_TELA.length = registrados;
      // cor não conferida no bloco reprova; conferida, passa
      CONFERIDOS_NA_TELA.push(entrada);
      expect(falhasDe(secaoId)).toEqual([]);
      const par = paresDaFonte(comId, "src/x.tsx").find((o) => o.chave === "white|white/10");
      expect(falhasDe(par!)[0]).toMatch(/white\|white\/10 não/);
    } finally {
      CONFERIDOS_NA_TELA.length = registrados;
    }
    // foto sem nome de arquivo no markup (import) ou arquivo que não existe: falha alta
    expect(() =>
      paresDaFonte(foto.replace('src="/textures/carbon-fibre.png"', "src={heroImg}"), "src/x.tsx"),
    ).toThrow(/sem nome de arquivo/);
    expect(() =>
      paresDaFonte(foto.replace("carbon-fibre.png", "nao-existe.png"), "src/x.tsx"),
    ).toThrow(/0 arquivo/);
    // src dinâmico não se esconde atrás de outro arquivo citado na camada
    // (srcSet literal, data-*): cada fonte é resolvida por conta própria
    expect(() =>
      paresDaFonte(
        foto.replace(
          'src="/textures/carbon-fibre.png"',
          'src={heroImg} srcSet="/textures/carbon-fibre.png 1x" data-x="carbon-fibre.png"',
        ),
        "src/x.tsx",
      ),
    ).toThrow(/sem nome de arquivo/);
    // os BYTES entram no hash: mesmo markup e mesmo caminho, conteúdo novo,
    // assinatura nova
    const pasta = mkdtempSync(join(tmpdir(), "contraste-"));
    const [um, dois] = [join(pasta, "um.png"), join(pasta, "dois.png")];
    writeFileSync(um, "conteúdo 1");
    writeFileSync(dois, "conteúdo 2");
    bytesDoAsset("carbon-fibre.png"); // monta o índice de public/
    const original = indicePublic!.get("carbon-fibre.png")!;
    try {
      indicePublic!.set("carbon-fibre.png", [um]);
      const antes = camada(foto);
      indicePublic!.set("carbon-fibre.png", [dois]);
      expect(camada(foto)).not.toBe(antes);
      // <ResponsiveImage>: o AVIF/WebP que o navegador escolhe conta, não só o
      // fallback do src (trocar só o .avif muda a assinatura)
      const responsiva = foto.replace(
        '<img src="/textures/carbon-fibre.png" className="absolute inset-0" />',
        '<div className="absolute inset-0"><ResponsiveImage src="/defaults/barbershop-logo.png" /></div>',
      );
      const avif = indicePublic!.get("barbershop-logo.avif");
      expect(avif, "barbershop-logo.avif em public/").toHaveLength(1);
      try {
        indicePublic!.set("barbershop-logo.avif", [um]);
        const comUm = camada(responsiva);
        indicePublic!.set("barbershop-logo.avif", [dois]);
        expect(camada(responsiva)).not.toBe(comUm);
      } finally {
        indicePublic!.set("barbershop-logo.avif", avif!);
      }
    } finally {
      indicePublic!.set("carbon-fibre.png", original);
      rmSync(pasta, { recursive: true, force: true });
    }
  });

  it("comentário, regex e string não confundem a leitura", () => {
    expect(
      resumos(
        '// antes: className="bg-primary/80 text-white"\n' +
          "/* `crase` em comentário */\n" +
          'const r = (s: string) => s.replace(/[*_`#"}]/g, "");\n' +
          'const a = <div aria-label={c ? "a > b" : "x"} className="bg-marinho text-white"><i className="bg-white/10">x</i></div>;',
      ),
    ).toEqual(["white|white/10@marinho"]);
  });

  it("template com fundo fixo e cor condicional no ${...} é medido, no className ou numa variável", () => {
    for (const fonte of [
      'const a = <p className={`bg-muted/30 ${escuro ? "text-white" : "text-primary-foreground"}`}>x</p>;',
      'const classes = `bg-muted/30 ${escuro ? "text-white" : "text-primary-foreground"}`;',
    ])
      expect(resumos(fonte), fonte).toEqual([
        "primary-foreground|muted/30@background+card",
        "white|muted/30@background+card",
      ]);
    expect(
      falhasDe({ chave: "white|muted/30", onde: "src/x.tsx:1", contexto: PAGINA }).length,
    ).toBeGreaterThan(0);
  });

  it("a cor de texto do elemento, estados, dark: e ramos de ternário", () => {
    expect(paresDaClasse("rounded bg-muted/30 text-white hover:bg-gold/10")).toEqual([
      "white|muted/30",
      "white|gold/10",
    ]);
    expect(paresDaClasse("p-2 bg-muted/30")).toEqual(["foreground|muted/30"]);
    // cn("bg-card/50", !sel && "text-muted-foreground"): o texto condicional pode faltar
    expect(resumos('cn("bg-card/50 rounded", !sel && "text-muted-foreground")')).toEqual([
      "foreground|card/50@background+card",
      "muted-foreground|card/50@background+card",
    ]);
    // cn("bg-card/50 text-white", muted && "text-muted-foreground"): a posterior sobrescreve
    expect(resumos('cn("bg-card/50 text-white", muted && "text-muted-foreground")')).toEqual([
      "muted-foreground|card/50@background+card",
      "white|card/50@background+card",
    ]);
    // ramos do mesmo ternário nunca coexistem
    expect(resumos('cn(c ? "bg-card/50 text-white" : "text-muted-foreground")')).toEqual([
      "white|card/50@background+card",
    ]);
    // fundo ou cor de texto só do escuro
    expect(paresDaClasse("bg-card dark:hover:bg-white/10 dark:hover:text-white")).toEqual([
      "white|white/10#escuro",
    ]);
    expect(paresDaClasse("bg-primary/10 text-primary dark:text-white").sort()).toEqual([
      "primary|primary/10",
      "white|primary/10#escuro",
    ]);
    // parada de degradê com opacidade conta; camada decorativa sem texto não
    expect(paresDaClasse("bg-gradient-to-r from-primary/90 to-primary/20 text-white")).toEqual([
      "white|primary/90",
      "white|primary/20",
    ]);
    expect(paresDaClasse("absolute inset-0 bg-gradient-to-r from-marinho/95")).toEqual([]);
    expect(paresDaClasse("fixed inset-0 z-50 bg-black/80")).toEqual([]);
    expect(paresDaClasse("fixed inset-0 bg-black/80 text-white")).toEqual(["white|black/80"]);
  });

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

  it("os tokens que o 3.2b levou ao gamut sRGB continuam dentro dele", () => {
    // usados (ou candidatos) com /NN: fora do gamut o navegador pinta diferente
    for (const [tema, nomes] of [
      [
        CLARO,
        [
          "gold",
          "accent",
          "status-sucesso",
          "status-sucesso-fg",
          "status-aviso",
          "status-aviso-fg",
          "status-erro",
          "status-erro-fg",
          "status-info",
          "status-info-fg",
          "status-faltou",
          "status-faltou-fg",
        ],
      ],
      [ESCURO, ["primary", "gold", "accent"]],
    ] as const)
      for (const nome of nomes) expect(dentroDoSrgb(resolver(tema, nome)), `--${nome}`).toBe(true);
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

/*
 * O token só vale se o campo o usar. Uma classe de cor de contorno num campo
 * (border-border, border-gold/10) cobre o `border-input` e devolve o 1,3:1.
 */
describe("contorno dos campos (WCAG 1.4.11)", () => {
  const CAMPOS = new Set(["input", "select", "textarea", "Input", "Textarea", "SelectTrigger"]);
  const COR_DE_CONTORNO = /^border(-[trblxy])?-(?!input$|[1-9]|[trblxy]$|solid$|dashed$).+/;

  // Lê e analisa cada .tsx do src pelo compilador do TypeScript: 3,2 s sozinho no brizu-unit e mais de
  // 5 s com a máquina ocupada (medido em 23/12). Pula o parse de quem não tem nenhuma etiqueta de campo
  // (não há o que achar ali); o prazo próprio, 30 s, cobre a variação por carga, só neste caso.
  it("nenhum campo do src troca ou dispensa a cor de contorno padrão", () => {
    const erros: string[] = [];
    // montado a partir de CAMPOS: as duas listas não divergem
    const TEM_CAMPO = new RegExp(`<(?:${[...CAMPOS].join("|")})(?![\\w$.:-])`);
    for (const arquivo of readdirSync(join(RAIZ, "src"), { recursive: true }) as string[]) {
      if (!arquivo.endsWith(".tsx")) continue;
      const codigo = readFileSync(join(RAIZ, "src", arquivo), "utf8");
      if (!TEM_CAMPO.test(codigo)) continue;
      const fonte = ts.createSourceFile(
        arquivo,
        codigo,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      );
      const visitar = (no: ts.Node) => {
        if (
          (ts.isJsxSelfClosingElement(no) || ts.isJsxOpeningElement(no)) &&
          CAMPOS.has(no.tagName.getText())
        ) {
          const atributo = no.attributes.properties.find(
            (a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === "className",
          );
          const classes = (atributo?.initializer?.getText() ?? "").split(/[\s"'`{}(),]+/);
          const trocada = classes.some((c) => COR_DE_CONTORNO.test(c));
          // campo nativo com `border` sem cor usa a cor de divisória (--border)
          const semCor =
            /^[a-z]/.test(no.tagName.getText()) &&
            classes.includes("border") &&
            !classes.includes("border-input");
          if (trocada || semCor) erros.push(`${arquivo}: <${no.tagName.getText()}>`);
        }
        ts.forEachChild(no, visitar);
      };
      visitar(fonte);
    }
    expect(erros).toEqual([]);
  }, 30_000);
});
