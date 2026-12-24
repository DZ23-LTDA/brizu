/**
 * Quem gerencia a loja: a mesma regra que o banco confere em
 * brizu_gerencia_da_loja. Serve para a tela não oferecer o que seria recusado.
 */
const PAPEIS_DE_GERENCIA = new Set<string>(["owner", "admin", "manager"]);

export function gerenciaALoja(
  contextos: ReadonlyArray<{ kind: string; shopId?: string | null; role?: string | null }>,
  shopId: string | null | undefined,
): boolean {
  // papel NESTA loja (não no contexto ativo, que pode ser de outra)
  return contextos.some(
    (c) => c.kind === "admin" && c.shopId === shopId && PAPEIS_DE_GERENCIA.has(c.role ?? ""),
  );
}

const PAPEIS_QUE_BLOQUEIAM = new Set<string>(["owner", "admin"]);

/** Quem lança e remove bloqueio de agenda: a política "owners write blocks" (is_shop_owner). */
export function bloqueiaAgenda(
  contextos: ReadonlyArray<{ kind: string; shopId?: string | null; role?: string | null }>,
  shopId: string | null | undefined,
): boolean {
  return contextos.some(
    (c) => c.kind === "admin" && c.shopId === shopId && PAPEIS_QUE_BLOQUEIAM.has(c.role ?? ""),
  );
}

const PAPEIS_DA_EQUIPE = new Set<string>([...PAPEIS_DE_GERENCIA, "reception"]);

/**
 * Equipe da loja: a gestão e a recepção (a mesma regra de is_shop_staff no
 * banco). O profissional não entra: não lê fichas de clientes da loja.
 */
export function equipeDaLoja(
  contextos: ReadonlyArray<{ kind: string; shopId?: string | null; role?: string | null }>,
  shopId: string | null | undefined,
): boolean {
  return contextos.some(
    (c) => c.kind === "admin" && c.shopId === shopId && PAPEIS_DA_EQUIPE.has(c.role ?? ""),
  );
}
