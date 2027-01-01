export type Variante = { nome: string; url: string };

export function lerVariantes(texto: string | null | undefined): Variante[];

export function ordemDasMedicoes<M, P, V>(entrada: {
  execucoes: number;
  metodos: readonly M[];
  paginas: readonly P[];
  variantes: readonly V[];
}): Array<{ execucao: number; metodo: M; pagina: P; variante: V }>;
