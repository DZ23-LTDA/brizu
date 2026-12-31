/**
 * Gravação que não pode se perder por uma falha passageira: repete um número
 * pequeno de vezes enquanto o banco responder com erro. Só para o que pode ser
 * repetido sem efeito em dobro. `gravar` monta a chamada a cada vez.
 *
 * Devolve a última resposta: quem chama decide o que fazer com o erro.
 */
export async function comTentativas<R extends { error: { code?: string } | null }>(
  gravar: () => PromiseLike<R>,
  esperas: readonly number[] = [100, 300],
): Promise<R> {
  let resposta = await gravar();
  for (const ms of esperas) {
    // 22023: o próprio pedido está errado, e repetir dá o mesmo
    if (!resposta.error || resposta.error.code === "22023") return resposta;
    await new Promise((seguir) => setTimeout(seguir, ms));
    resposta = await gravar();
  }
  return resposta;
}
