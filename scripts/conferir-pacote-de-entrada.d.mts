/**
 * Tipos de scripts/conferir-pacote-de-entrada.mjs (a conferência do pacote de entrada no build,
 * usada em tests/unit/conferir-pacote-de-entrada.test.ts).
 */

export type MarcaDoPacote = { texto: string; origem: string };

/** Textos que só existem em um módulo: se aparecem no pacote de entrada, o módulo voltou para lá. */
export const MARCAS: MarcaDoPacote[];

/** Rotas cuja carga inicial não pode levar certos módulos. */
export const ROTAS_LEVES: Array<{ rota: string; marcas: MarcaDoPacote[] }>;

export type ResultadoDoPacote = {
  /** Nome do pedaço de entrada (o script de módulo da raiz). */
  entrada: string;
  /** Quantos pedaços formam o pacote de entrada (a entrada e o que ela importa de forma estática). */
  pedacos: number;
  kbComprimidos: number;
  problemas: string[];
};

/** Confere o build em `pastaDoBuild` (ex.: ".output"); lança se o manifesto ou a entrada não existirem. */
export function conferir(pastaDoBuild: string): Promise<ResultadoDoPacote>;
