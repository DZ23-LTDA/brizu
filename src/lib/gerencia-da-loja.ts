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
