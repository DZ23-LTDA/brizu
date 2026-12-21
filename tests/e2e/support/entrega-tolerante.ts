/*
 * Entrega de resposta interceptada que tolera a página já ter navegado.
 *
 * Quando o teste navega com pedidos no ar, o Playwright descarta o pedido
 * antigo e o fulfill dele lança "Fetch response has been disposed" (TEC-10,
 * medicao-privacidade). Isso não é falha do app: não há mais para quem
 * entregar. A ordem aqui é fixa: o pedido é REGISTRADO primeiro (as asserções
 * de privacidade leem o registro) e só depois entregue; só o erro de entrega
 * descartada é engolido, qualquer outro sobe.
 */

const ENTREGA_DESCARTADA =
  /Fetch response has been disposed|Target page, context or browser has been closed/;

export function entregaDescartada(erro: unknown): boolean {
  return ENTREGA_DESCARTADA.test(erro instanceof Error ? erro.message : String(erro));
}

/**
 * Registra `item` em `lista` e então roda `entregar`. Devolve false quando a
 * entrega foi descartada porque a página já tinha ido embora; o registro fica.
 */
export async function registrarEEntregar<T>(
  lista: T[],
  item: T,
  entregar: () => Promise<void>,
): Promise<boolean> {
  lista.push(item);
  return entregarTolerante(entregar);
}

/** Roda `entregar`, engolindo só a entrega descartada. */
export async function entregarTolerante(entregar: () => Promise<void>): Promise<boolean> {
  try {
    await entregar();
    return true;
  } catch (erro) {
    if (entregaDescartada(erro)) return false;
    throw erro;
  }
}
