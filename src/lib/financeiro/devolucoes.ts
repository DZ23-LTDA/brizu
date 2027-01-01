/**
 * A devolução ao cliente é uma despesa no livro, e o total de despesas que o banco manda a traz
 * dentro (migração 20261124003162). A tela a mostra separada: Receitas, Devoluções, Despesas.
 */
type Livro = {
  receitas_centavos: number;
  /** com as devoluções dentro */
  despesas_centavos: number;
  /** a parte das despesas que é devolução; ausente = banco sem a 20261124003162 */
  devolucoes_centavos?: number;
};

export function separarDevolucoes(livro: Livro) {
  const devolucoes = livro.devolucoes_centavos ?? 0;
  return {
    devolucoes,
    despesas: livro.despesas_centavos - devolucoes,
    resultado: livro.receitas_centavos - livro.despesas_centavos,
  };
}
