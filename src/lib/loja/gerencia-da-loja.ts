/**
 * Quem gerencia a loja: a mesma regra que o banco confere em
 * brizu_gerencia_da_loja e, nos bloqueios de agenda, em is_shop_manager. Serve
 * para a tela não oferecer o que seria recusado.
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

/** Dona ou sócia com papel owner NESTA loja (a mesma regra de brizu_dona_da_loja no banco). */
export function donaDaLoja(
  contextos: ReadonlyArray<{ kind: string; shopId?: string | null; role?: string | null }>,
  shopId: string | null | undefined,
): boolean {
  return contextos.some((c) => c.kind === "admin" && c.shopId === shopId && c.role === "owner");
}
