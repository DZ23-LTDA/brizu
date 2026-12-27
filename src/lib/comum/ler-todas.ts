const PAGINA = 1000;

/**
 * Lê tudo, página a página: a API devolve no máximo 1.000 linhas por vez, e uma lista cortada passaria por completa.
 * A consulta precisa de uma ordem que não empate.
 */
export async function lerTodas<T>(
  pagina: (de: number, ate: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const todas: T[] = [];
  for (let de = 0; ; de += PAGINA) {
    const { data, error } = await pagina(de, de + PAGINA - 1);
    if (error) throw error instanceof Error ? error : new Error("falha na leitura");
    const lote = data ?? [];
    todas.push(...lote);
    if (lote.length < PAGINA) return todas;
  }
}
