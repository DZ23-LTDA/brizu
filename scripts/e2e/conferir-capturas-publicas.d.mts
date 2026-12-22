/** Tipos de scripts/e2e/conferir-capturas-publicas.mjs (a checagem das capturas públicas). */
export interface OpcoesDaChecagem {
  senhas?: string[];
  token?: string;
  publicos?: Set<string>;
  /** Os endereços públicos da marca (enderecosDaMarca), aceitos como palavra inteira. */
  enderecosDaMarca?: string[];
}
export function cpfValido(digitos: string): boolean;
export function publicosDoCodigo(raiz: string): Set<string>;
export function exemplosPublicos(raiz: string): Set<string>;
export function enderecosDaMarca(raiz: string): string[];
export function formaDoDominio(texto: string): string | null;
export function achadosDoTexto(nome: string, texto: string, opcoes?: OpcoesDaChecagem): string[];
export function achadosDoPng(nome: string, bytes: Buffer): string[];
export function achadosDaPasta(pasta: string, opcoes?: OpcoesDaChecagem): string[];
