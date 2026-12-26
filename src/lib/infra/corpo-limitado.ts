/**
 * Lê um corpo (pedido público ou resposta de fora) com teto de bytes, contando o
 * que chega: o cabeçalho de tamanho pode faltar ou mentir. Null = passou do teto.
 */
export async function lerBytesAte(
  corpo: Pick<Request, "headers" | "body">,
  maximo: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const declarado = Number(corpo.headers.get("content-length"));
  if (Number.isFinite(declarado) && declarado > maximo) return null;
  if (!corpo.body) return new Uint8Array(0);

  const leitor = corpo.body.getReader();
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
  return bytes;
}

/** O mesmo, em texto. Null = passou do teto. Texto que não é UTF-8 lança. */
export async function lerCorpoAte(request: Request, maximo: number): Promise<string | null> {
  const bytes = await lerBytesAte(request, maximo);
  return bytes && new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
