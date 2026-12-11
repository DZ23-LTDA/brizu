/**
 * Validação dos parâmetros de busca (?a=b) das rotas, sem zod (G6 item 9, O4).
 *
 * O validateSearch de uma rota fica no bundle principal do navegador (o code
 * split do TanStack só separa componente e loader). Com zod ali, toda página
 * pública carregava a biblioteca inteira (~23 KiB br) antes de pintar. Estes
 * validadores fazem o mesmo trabalho com poucas linhas e mantêm o contrato que
 * as rotas e os testes usam: parse, safeParse e a interface Standard Schema
 * ("~standard") que o router aceita como validateSearch.
 *
 * O comportamento replica o do zod 4 nos casos usados (equivalência conferida em
 * tests/unit/validar-busca.test.ts contra o próprio zod).
 */

/** Erro de parâmetro inválido (o router mostra a tela de erro da rota). */
export class ErroDeBusca extends Error {
  constructor(campo: string, motivo: string) {
    super(`parâmetro de busca inválido: ${campo} (${motivo})`);
    this.name = "ErroDeBusca";
  }
}

type Resultado<T> = { value: T; issues?: undefined } | { issues: { message: string }[] };

export type EsquemaDeBusca<T> = {
  parse(entrada: unknown): T;
  safeParse(entrada: unknown): { success: true; data: T } | { success: false; error: Error };
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: "brizu";
    validate(entrada: unknown): Resultado<T>;
    /** Só tipo (Standard Schema): é por aqui que o router sabe o formato da busca. */
    readonly types?: { readonly input: Partial<T>; readonly output: T };
  };
};

/** Monta o esquema a partir de uma função que lê a busca ou lança ErroDeBusca. */
export function esquemaDeBusca<T>(ler: (busca: Record<string, unknown>) => T): EsquemaDeBusca<T> {
  const parse = (entrada: unknown): T => {
    if (typeof entrada !== "object" || entrada === null || Array.isArray(entrada)) {
      throw new ErroDeBusca("(busca)", "não é um objeto");
    }
    return ler(entrada as Record<string, unknown>);
  };
  return {
    parse,
    safeParse(entrada) {
      try {
        return { success: true, data: parse(entrada) };
      } catch (erro) {
        return { success: false, error: erro instanceof Error ? erro : new Error(String(erro)) };
      }
    },
    "~standard": {
      version: 1,
      vendor: "brizu",
      validate(entrada) {
        try {
          return { value: parse(entrada) };
        } catch (erro) {
          return { issues: [{ message: erro instanceof Error ? erro.message : String(erro) }] };
        }
      },
    },
  };
}

/** Como z.string().catch("").default(""): texto, ou "" para ausente ou de outro tipo. */
export function textoOuVazio(valor: unknown): string {
  return typeof valor === "string" ? valor : "";
}

/** Como z.coerce.number().int().min(1).catch(1).default(1) (no zod 4, int() exige inteiro seguro). */
export function paginaOuUm(valor: unknown): number {
  if (valor === undefined) return 1;
  let n: number;
  try {
    n = Number(valor);
  } catch {
    return 1;
  }
  return Number.isSafeInteger(n) && n >= 1 ? n : 1;
}

/** Como z.enum(opcoes).optional(): ausente passa; fora da lista lança. */
export function opcaoOpcional<const O extends readonly string[]>(
  campo: string,
  valor: unknown,
  opcoes: O,
): O[number] | undefined {
  if (valor === undefined) return undefined;
  if (typeof valor === "string" && (opcoes as readonly string[]).includes(valor)) {
    return valor as O[number];
  }
  throw new ErroDeBusca(campo, "fora das opções");
}

/** A mesma expressão de UUID do zod 4 (z.string().uuid()). */
const UUID =
  /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;

/** Como z.string().uuid().optional(): ausente passa; outro valor lança. */
export function uuidOpcional(campo: string, valor: unknown): string | undefined {
  if (valor === undefined) return undefined;
  if (typeof valor === "string" && UUID.test(valor)) return valor;
  throw new ErroDeBusca(campo, "não é um UUID");
}

/** Como z.string().max(maximo).optional(): ausente passa; outro tipo ou longo lança. */
export function textoOpcional(campo: string, valor: unknown, maximo: number): string | undefined {
  if (valor === undefined) return undefined;
  if (typeof valor !== "string") throw new ErroDeBusca(campo, "não é texto");
  if (valor.length > maximo) throw new ErroDeBusca(campo, `mais de ${maximo} caracteres`);
  return valor;
}

type ChavesOpcionais<T> = { [K in keyof T]-?: undefined extends T[K] ? K : never }[keyof T];
/** Campo que pode faltar vira opcional (campo?:), como no tipo que o zod gera. */
export type SemAusentes<T> = { [K in Exclude<keyof T, ChavesOpcionais<T>>]: T[K] } & {
  [K in ChavesOpcionais<T>]?: Exclude<T[K], undefined>;
};

/**
 * Como o zod: campo opcional ausente da busca não aparece na saída; campo
 * enviado (mesmo como undefined) mantém a chave.
 */
export function semAusentes<T extends Record<string, unknown>>(
  objeto: T,
  entrada: Record<string, unknown>,
): SemAusentes<T> {
  return Object.fromEntries(
    Object.entries(objeto).filter(([chave, v]) => v !== undefined || chave in entrada),
  ) as SemAusentes<T>;
}
