/**
 * Quantos avisos a central de atendimento humano dá de uma vez. Muitos pedidos
 * chegando juntos (uma queda da fila da Sofia que manda várias conversas para
 * revisão, por exemplo) não podem virar uma rajada de toasts, sons e vozes,
 * nem um escalonamento por conversa a cada nível: acima do limite, um aviso só,
 * com a contagem.
 */

/** Acima disso, um aviso-resumo em vez de um por pedido. */
export const AVISOS_INDIVIDUAIS_MAX = 3;

/** Mudanças em tempo real dentro deste intervalo viram uma leitura só. */
export const ESPERA_DA_LEITURA_MS = 1_500;

export type AvisoAgrupado<T> =
  | { tipo: "nenhum" }
  | { tipo: "individuais"; itens: T[] }
  | { tipo: "resumo"; quantos: number; itens: T[] };

/** Um aviso por pedido até o limite; acima dele, um resumo com a contagem. */
export function agruparAvisos<T>(itens: T[], max = AVISOS_INDIVIDUAIS_MAX): AvisoAgrupado<T> {
  if (itens.length === 0) return { tipo: "nenhum" };
  if (itens.length > max) return { tipo: "resumo", quantos: itens.length, itens };
  return { tipo: "individuais", itens };
}

/**
 * Janela da rajada: pedidos que chegam espaçados (uma leitura por pedido) contam
 * juntos dentro dela. Passados os avisos individuais da janela, os seguintes
 * entram num resumo só, com a contagem acumulada.
 */
export const JANELA_DA_RAJADA_MS = 60_000;
/** Som e voz do resumo, no máximo uma vez neste intervalo (o toast se atualiza). */
export const INTERVALO_DO_SOM_DO_RESUMO_MS = 30_000;

export interface EstadoDaRajada {
  /** Quando saiu cada aviso individual da janela. */
  marcas: number[];
  /** Quantos pedidos a rajada já teve (os avisados um a um e os do resumo). */
  resumidos: number;
  /** O último pedido avisado (individual ou no resumo). */
  ultimo: number;
  /** Quando o resumo tocou som e voz pela última vez. */
  somDoResumo: number;
}

export const RAJADA_VAZIA: EstadoDaRajada = {
  marcas: [],
  resumidos: 0,
  ultimo: Number.NEGATIVE_INFINITY,
  somDoResumo: Number.NEGATIVE_INFINITY,
};

export type PlanoDosAvisos<T> =
  | { tipo: "nenhum"; estado: EstadoDaRajada }
  | { tipo: "individuais"; itens: T[]; estado: EstadoDaRajada }
  | { tipo: "resumo"; quantos: number; tocar: boolean; estado: EstadoDaRajada };

/**
 * Decide os avisos de uma leitura levando em conta as leituras anteriores: uma
 * rajada espaçada (vários pedidos, uma leitura cada) não vira um aviso por
 * pedido. Até `max` avisos individuais por janela; depois, um resumo com a
 * contagem acumulada da rajada, que só toca de novo depois do intervalo. A
 * rajada acaba quando a janela passa sem pedido novo.
 */
export function planejarAvisos<T>(
  novos: T[],
  anterior: EstadoDaRajada,
  agora: number,
  max = AVISOS_INDIVIDUAIS_MAX,
): PlanoDosAvisos<T> {
  const acabou = agora - anterior.ultimo > JANELA_DA_RAJADA_MS;
  const base: EstadoDaRajada = acabou
    ? RAJADA_VAZIA
    : { ...anterior, marcas: anterior.marcas.filter((m) => agora - m <= JANELA_DA_RAJADA_MS) };
  if (novos.length === 0) return { tipo: "nenhum", estado: base };
  if (base.resumidos === 0 && base.marcas.length + novos.length <= max) {
    return {
      tipo: "individuais",
      itens: novos,
      estado: { ...base, marcas: [...base.marcas, ...novos.map(() => agora)], ultimo: agora },
    };
  }
  // o resumo conta a rajada inteira: os já avisados um a um e os de agora
  const quantos = (base.resumidos === 0 ? base.marcas.length : base.resumidos) + novos.length;
  const tocar = agora - base.somDoResumo >= INTERVALO_DO_SOM_DO_RESUMO_MS;
  return {
    tipo: "resumo",
    quantos,
    tocar,
    estado: {
      ...base,
      resumidos: quantos,
      ultimo: agora,
      somDoResumo: tocar ? agora : base.somDoResumo,
    },
  };
}

/** 0 = 1 min, 1 = 3 min, 2 = 5 min de espera; -1 = ainda não escala. */
export type NivelDaEspera = -1 | 0 | 1 | 2;

export function nivelDaEspera(minutos: number): NivelDaEspera {
  if (minutos >= 5) return 2;
  if (minutos >= 3) return 1;
  if (minutos >= 1) return 0;
  return -1;
}

/** Marca de "não escala mais" (a conversa foi assumida ou aberta). */
export const ESCALONAMENTO_ENCERRADO = 99;

/**
 * Os pedidos que sobem de nível neste tique, agrupados por nível. Atualiza a
 * marca de cada um (o nível já avisado) em `escalados`, para não repetir.
 */
export function escalonamentosDoTique<T extends { id: string }>(
  pendentes: T[],
  minutosDe: (pedido: T) => number,
  escalados: Map<string, number>,
): Map<0 | 1 | 2, T[]> {
  const porNivel = new Map<0 | 1 | 2, T[]>();
  for (const pedido of pendentes) {
    const nivel = nivelDaEspera(minutosDe(pedido));
    const anterior = escalados.get(pedido.id) ?? -1;
    if (nivel === -1 || nivel <= anterior || anterior >= ESCALONAMENTO_ENCERRADO) continue;
    escalados.set(pedido.id, nivel);
    const lista = porNivel.get(nivel) ?? [];
    lista.push(pedido);
    porNivel.set(nivel, lista);
  }
  return porNivel;
}
