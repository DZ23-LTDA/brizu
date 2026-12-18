/**
 * Apoio do e2e fontes-reserva: os blocos da primeira tela, pareados entre a
 * abertura com a fonte da marca e a abertura com a reserva.
 */
export type Bloco = { chave: string; texto: string; y: number; altura: number };

/**
 * Pareia os blocos das duas aberturas (mesma ordem, conferida aqui) e fica com
 * os da primeira tela. Um bloco conta se estiver na tela em QUALQUER das duas
 * aberturas: decidir só pela posição com a marca deixaria passar o bloco que a
 * reserva mostrava na primeira tela e a troca da fonte empurrou para baixo, que
 * é justamente o salto que o teste existe para pegar.
 */
export function blocosDaPrimeiraTela(marca: Bloco[], reserva: Bloco[], alturaDaTela: number) {
  // o pareamento é por índice: listas de tamanhos diferentes não são as mesmas telas
  if (marca.length !== reserva.length)
    throw new Error(
      `as duas aberturas têm ${marca.length} e ${reserva.length} blocos: não dá para parear`,
    );
  const fora = marca.findIndex((b, i) => b.chave !== reserva[i]!.chave);
  if (fora >= 0)
    throw new Error(
      `o bloco ${fora} difere entre as aberturas (${marca[fora]!.chave} x ${reserva[fora]!.chave})`,
    );
  return marca
    .map((b, i) => ({ ...b, reserva: reserva[i]! }))
    .filter((b) => b.y < alturaDaTela || b.reserva.y < alturaDaTela);
}
