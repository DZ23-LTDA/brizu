/**
 * Contraste do indicador de foco (WCAG 2.4.7, 1.4.11 e 2.4.13): a conta, sem navegador.
 *
 * `medirFocoAtual` (support/teclado.ts) mede no navegador o que foi DESENHADO (cor já resolvida
 * para RGBA por um canvas, de qualquer sintaxe: rgb, oklch, color-mix) e entrega estas medidas;
 * aqui só se decide. O limite é 3:1 contra o fundo ao redor e 2 px de espessura. Se der falso
 * positivo, a regra é ajustar a MEDIÇÃO (de onde sai o fundo, qual sombra conta), nunca afrouxar
 * o limite.
 */

export type Rgba = readonly [number, number, number, number];

/** uma sombra de caixa (anel de foco do Tailwind e do Radix: ring = sombra sem desfoque) */
export type SombraMedida = {
  cor: Rgba;
  /** espalhamento em px: a espessura do anel */
  espalhamento: number;
  desfoque: number;
  /** sombra interna (anel por dentro do elemento) */
  interna: boolean;
};

export type MedidaDoFoco = {
  /** o que recebeu o foco, para a mensagem */
  alvo: string;
  outline: { estilo: string; largura: number; deslocamento: number; cor: Rgba };
  sombras: SombraMedida[];
  /** o fundo composto onde o indicador aparece por FORA do elemento (cadeia de pais) */
  fundoAoRedor: Rgba;
  /** o fundo composto do próprio elemento (para indicador por DENTRO) */
  fundoDoElemento: Rgba;
};

export const CONTRASTE_MINIMO = 3;
export const ESPESSURA_MINIMA_PX = 2;

export type Indicador = {
  tipo: "outline" | "anel" | "anel-interno";
  espessura: number;
  contraste: number;
};

export type Avaliacao = { ok: boolean; melhor: Indicador | null; motivo: string };

/** `a` composto sobre o fundo opaco `b` (canais 0-255, alfa 0-1) */
export function comporSobre(a: Rgba, b: Rgba): [number, number, number] {
  const al = a[3];
  return [0, 1, 2].map((i) => Math.round((a[i] ?? 0) * al + (b[i] ?? 0) * (1 - al))) as [
    number,
    number,
    number,
  ];
}

function canalLinear(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminancia([r, g, b]: readonly [number, number, number]): number {
  return 0.2126 * canalLinear(r) + 0.7152 * canalLinear(g) + 0.0722 * canalLinear(b);
}

export function razaoDeContraste(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  const [claro, escuro] = [luminancia(a), luminancia(b)].sort((x, y) => y - x) as [number, number];
  return (claro + 0.05) / (escuro + 0.05);
}

const opaco = (f: Rgba): [number, number, number] => [f[0], f[1], f[2]];

/** os indicadores que existem no elemento, com espessura e contraste contra o fundo certo */
export function indicadoresDe(m: MedidaDoFoco): Indicador[] {
  const achados: Indicador[] = [];
  const o = m.outline;
  if (o.estilo !== "none" && o.estilo !== "hidden" && o.largura > 0 && o.cor[3] > 0) {
    // contorno com deslocamento negativo desenha por dentro: o fundo é o do elemento
    const fundo = o.deslocamento < 0 ? m.fundoDoElemento : m.fundoAoRedor;
    achados.push({
      tipo: "outline",
      espessura: o.largura,
      contraste: razaoDeContraste(comporSobre(o.cor, fundo), opaco(fundo)),
    });
  }
  // Na pilha de box-shadow a PRIMEIRA sombra fica por cima. Num anel de Tailwind com deslocamento
  // (ring + ring-offset) a camada de cima é a faixa do deslocamento (cor do fundo) e a do anel,
  // por baixo, declara o espalhamento TOTAL (deslocamento + anel): só a parte que sobra além das
  // camadas de cima aparece. A espessura medida é essa faixa visível, não o espalhamento declarado.
  let coberto = 0;
  for (const s of m.sombras) {
    // anel = sombra sólida com espalhamento; sombra só de desfoque é profundidade, não foco
    if (s.espalhamento <= 0 || s.desfoque > 1 || s.cor[3] <= 0) continue;
    const fundo = s.interna ? m.fundoDoElemento : m.fundoAoRedor;
    const visivel = s.interna ? s.espalhamento : s.espalhamento - coberto;
    if (!s.interna) coberto = Math.max(coberto, s.espalhamento);
    if (visivel <= 0) continue;
    achados.push({
      tipo: s.interna ? "anel-interno" : "anel",
      espessura: visivel,
      contraste: razaoDeContraste(comporSobre(s.cor, fundo), opaco(fundo)),
    });
  }
  return achados;
}

/** o foco é visível se algum indicador chega a 3:1 e a 2 px */
export function avaliarFoco(m: MedidaDoFoco): Avaliacao {
  const lista = indicadoresDe(m);
  if (!lista.length) {
    return {
      ok: false,
      melhor: null,
      motivo: "nenhum indicador de foco desenhado (sem contorno nem anel)",
    };
  }
  const bons = lista.filter(
    (i) => i.contraste >= CONTRASTE_MINIMO && i.espessura >= ESPESSURA_MINIMA_PX,
  );
  if (bons.length) {
    const melhor = [...bons].sort((a, b) => b.contraste - a.contraste)[0] as Indicador;
    return { ok: true, melhor, motivo: "" };
  }
  const melhor = [...lista].sort((a, b) => b.contraste - a.contraste)[0] as Indicador;
  const falhas: string[] = [];
  if (melhor.contraste < CONTRASTE_MINIMO) {
    falhas.push(`contraste ${melhor.contraste.toFixed(2)}:1 (mínimo ${CONTRASTE_MINIMO}:1)`);
  }
  if (melhor.espessura < ESPESSURA_MINIMA_PX) {
    falhas.push(`espessura ${melhor.espessura}px (mínimo ${ESPESSURA_MINIMA_PX}px)`);
  }
  return {
    ok: false,
    melhor,
    motivo: `${melhor.tipo}: ${falhas.join("; ") || "nenhum indicador cumpre os dois limites juntos"}`,
  };
}
