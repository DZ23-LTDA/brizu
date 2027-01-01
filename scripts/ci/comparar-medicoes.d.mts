/**
 * Tipos de scripts/ci/comparar-medicoes.mjs (comparação de duas medições do
 * medir-desempenho, só entre máquinas da mesma classe).
 */

type Valor = { base: number | null | undefined; alvo: number | null | undefined };

export type Linha = {
  pagina: string;
  metodo: string;
  lcpMs: Valor;
  fcpMs: Valor;
  tbtMs: Valor;
  cls: Valor;
};

export type Comparacao = {
  estado: "ok" | "invalido" | "classes-diferentes";
  motivo?: string;
  indices?: { base: number | null; alvo: number | null };
  diferenca?: number;
  linhas?: Linha[];
};

/** Maior diferença relativa aceita entre os benchmarkIndex (0,15). */
export const LIMITE_PADRAO: number;

/** benchmarkIndex da máquina de uma medição (mediana das execuções válidas), ou null. */
export function indiceDaMaquina(resumo: unknown): number | null;

/** Diferença relativa entre duas máquinas, sobre a mais lenta. */
export function diferencaDeClasse(a: number, b: number): number;

/** Compara os resumo.json da base e do alvo. */
export function comparar(base: unknown, alvo: unknown, limite?: number): Comparacao;

/** Texto em markdown do resultado. */
export function relatorio(r: Comparacao, limite?: number): string;
