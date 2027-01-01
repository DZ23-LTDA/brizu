export const FONTE: string;
export const COMMIT_PADRAO: string;
export function urlDoArquivo(commit: string, tipo: "estadual" | "municipal", ano: number): string;
export function conferirForma(texto: string, rotulo: string): unknown[];
export function sha256(texto: string): string;
export function montarSql(carga: {
  ano: number;
  /** Nulo = arquivos de uma pasta local; a versão grava "pasta-local". */
  commit: string | null;
  estadual: string;
  municipal: string;
}): string;
export function explicarResultado(
  ano: number,
  status: number | null,
  stdout: string,
  stderr: string,
  erroAoRodar?: string | null,
): string;
