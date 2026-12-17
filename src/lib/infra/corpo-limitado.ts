/**
 * Lê o corpo de um pedido público com teto de bytes, contando o que chega (o
 * cabeçalho de tamanho pode faltar ou mentir). Null = passou do teto. Texto que
 * não é UTF-8 lança.
 */
export async function lerCorpoAte(request: Request, maximo: number): Promise<string | null> {
  const declarado = Number(request.headers.get("content-length"));
  if (Number.isFinite(declarado) && declarado > maximo) return null;
  if (!request.body) return "";

  const leitor = request.body.getReader();
  const pedacos: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.byteLength;
    if (total > maximo) {
      await leitor.cancel();
      return null;
    }
    pedacos.push(value);
  }

  const bytes = new Uint8Array(total);
  let posicao = 0;
  for (const pedaco of pedacos) {
    bytes.set(pedaco, posicao);
    posicao += pedaco.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
